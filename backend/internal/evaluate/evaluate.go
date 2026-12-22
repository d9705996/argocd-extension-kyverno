// Package evaluate checks manifests against a cluster's Kyverno policies
// before they are applied, with the Kyverno CLI, offline: the CLI gets the
// policies, exceptions and manifests as files and never talks to a cluster.
package evaluate

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/kazmkorkmaz/argocd-extension-kyverno/backend/internal/kube"
	"github.com/kazmkorkmaz/argocd-extension-kyverno/backend/internal/reports"
)

// ErrNoCLI: the backend image has no Kyverno CLI.
var ErrNoCLI = errors.New("the Kyverno CLI is not installed in the backend image")

// ErrBusy: too many evaluations are running.
var ErrBusy = errors.New("too many pre-sync checks are running, try again shortly")

// Object is an untyped Kubernetes object.
type Object = map[string]any

// Policy types the CLI evaluates offline. Image policies need registry access
// and mutating / generating / deleting policies don't validate, so they are
// left out; so are the legacy kyverno.io types, which Kyverno >= 1.20 rejects.
var policyPaths = []string{
	"/apis/policies.kyverno.io/v1/validatingpolicies",
	"/apis/policies.kyverno.io/v1/namespacedvalidatingpolicies",
}

var exceptionPaths = []string{
	"/apis/policies.kyverno.io/v1/policyexceptions",
}

// Policies lists the validating policies and the exceptions of a cluster,
// stripped to what the CLI needs (no status, no managed fields).
func Policies(ctx context.Context, g reports.Getter) (policies, exceptions []Object, err error) {
	load := func(paths []string) ([]Object, error) {
		var out []Object
		for _, p := range paths {
			var l struct {
				APIVersion string   `json:"apiVersion"`
				Items      []Object `json:"items"`
			}
			if err := g.Get(ctx, p, &l); err != nil {
				if errors.Is(err, kube.ErrNotFound) {
					continue
				}
				return nil, fmt.Errorf("list %s: %w", p, err)
			}
			kind := kindOf(p)
			for _, o := range l.Items {
				out = append(out, clean(o, "policies.kyverno.io/v1", kind))
			}
		}
		return out, nil
	}
	if policies, err = load(policyPaths); err != nil {
		return nil, nil, err
	}
	if exceptions, err = load(exceptionPaths); err != nil {
		return nil, nil, err
	}
	return policies, exceptions, nil
}

var kinds = map[string]string{
	"validatingpolicies":           "ValidatingPolicy",
	"namespacedvalidatingpolicies": "NamespacedValidatingPolicy",
	"policyexceptions":             "PolicyException",
}

func kindOf(path string) string { return kinds[path[strings.LastIndex(path, "/")+1:]] }

// List responses omit apiVersion / kind on items; set them back.
func clean(o Object, apiVersion, kind string) Object {
	md, _ := o["metadata"].(map[string]any)
	meta := Object{}
	for _, k := range []string{"name", "namespace", "labels", "annotations"} {
		if v, ok := md[k]; ok {
			meta[k] = v
		}
	}
	return Object{"apiVersion": apiVersion, "kind": kind, "metadata": meta, "spec": o["spec"]}
}

// Actions returns each policy's validation actions by name (default Deny).
func Actions(policies []Object) map[string][]string {
	out := map[string][]string{}
	for _, p := range policies {
		md, _ := p["metadata"].(map[string]any)
		spec, _ := p["spec"].(map[string]any)
		name, _ := md["name"].(string)
		var acts []string
		if l, ok := spec["validationActions"].([]any); ok {
			for _, a := range l {
				if s, ok := a.(string); ok {
					acts = append(acts, s)
				}
			}
		}
		if len(acts) == 0 {
			acts = []string{"Deny"}
		}
		out[name] = acts
	}
	return out
}

// Runner runs the Kyverno CLI.
type Runner struct {
	CLI     string        // path of the kyverno binary
	Timeout time.Duration // per evaluation
	slots   chan struct{}
}

func NewRunner(cli string, parallel int, timeout time.Duration) *Runner {
	if parallel < 1 {
		parallel = 1
	}
	return &Runner{CLI: cli, Timeout: timeout, slots: make(chan struct{}, parallel)}
}

// Available reports whether the CLI binary exists.
func (r *Runner) Available() bool {
	if r == nil || r.CLI == "" {
		return false
	}
	_, err := exec.LookPath(r.CLI)
	return err == nil
}

// Run evaluates resources against policies (with exceptions) and returns the
// results, as the CLI's policy report.
func (r *Runner) Run(ctx context.Context, policies, exceptions, resources []Object) (_ []reports.Result, resultErr error) {
	if !r.Available() {
		return nil, ErrNoCLI
	}
	if len(policies) == 0 || len(resources) == 0 {
		return []reports.Result{}, nil
	}
	select {
	case r.slots <- struct{}{}:
		defer func() { <-r.slots }()
	case <-time.After(5 * time.Second):
		return nil, ErrBusy
	case <-ctx.Done():
		return nil, ctx.Err()
	}

	dir, err := os.MkdirTemp("", "kyverno-eval-")
	if err != nil {
		return nil, err
	}
	defer func() {
		if err := os.RemoveAll(dir); err != nil {
			resultErr = errors.Join(resultErr, fmt.Errorf("remove evaluation files: %w", err))
		}
	}()
	write := func(name string, objs []Object) (string, error) {
		var buf bytes.Buffer
		for i, o := range objs {
			if i > 0 {
				buf.WriteString("\n---\n")
			}
			b, err := json.Marshal(o) // JSON is valid YAML
			if err != nil {
				return "", err
			}
			buf.Write(b)
		}
		p := filepath.Join(dir, name)
		return p, os.WriteFile(p, buf.Bytes(), 0o600)
	}
	pPath, err := write("policies.yaml", policies)
	if err != nil {
		return nil, err
	}
	rPath, err := write("resources.yaml", resources)
	if err != nil {
		return nil, err
	}
	args := []string{"apply", pPath, "--resource", rPath, "--policy-report", "--output-format", "json", "--remove-color"}
	if len(exceptions) > 0 {
		ePath, err := write("exceptions.yaml", exceptions)
		if err != nil {
			return nil, err
		}
		args = append(args, "--exception", ePath)
	}

	ctx, cancel := context.WithTimeout(ctx, r.Timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, r.CLI, args...)
	cmd.Dir = dir
	cmd.Env = []string{"HOME=" + dir, "PATH=/usr/local/bin:/usr/bin:/bin"} // no kubeconfig, no cluster access
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	runErr := cmd.Run() // exits 1 when something fails: still a valid report
	if ctx.Err() != nil {
		return nil, fmt.Errorf("kyverno CLI timed out after %s", r.Timeout)
	}
	out := stdout.Bytes()
	if i := bytes.IndexByte(out, '{'); i >= 0 {
		if res, err := reports.Parse(out[i:]); err == nil {
			return res, nil
		}
	}
	msg := strings.TrimSpace(stderr.String())
	if len(msg) > 500 {
		msg = msg[:500]
	}
	return nil, fmt.Errorf("kyverno CLI failed (%v): %s", runErr, msg)
}
