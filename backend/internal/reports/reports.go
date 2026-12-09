// Package reports reads Kyverno policy reports and flattens them into
// per-resource results. Both report APIs Kyverno can write are supported:
// wgpolicyk8s.io/v1alpha2 (default) and openreports.io/v1alpha1.
package reports

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"sort"
	"strings"

	"github.com/kazmkorkmaz/argocd-extension-kyverno/backend/internal/kube"
)

// Getter is the subset of kube.Client used here (lets tests fake the API).
type Getter interface {
	Get(ctx context.Context, path string, out any) error
}

// ResourceRef identifies a Kubernetes object the way Argo CD does.
type ResourceRef struct {
	Group     string `json:"group"`
	Kind      string `json:"kind"`
	Namespace string `json:"namespace,omitempty"`
	Name      string `json:"name"`
}

func (r ResourceRef) Key() string {
	return r.Group + "/" + r.Kind + "/" + r.Namespace + "/" + r.Name
}

type Result struct {
	Policy    string      `json:"policy"`
	Rule      string      `json:"rule,omitempty"`
	Result    string      `json:"result"`
	Severity  string      `json:"severity,omitempty"`
	Category  string      `json:"category,omitempty"`
	Message   string      `json:"message,omitempty"`
	Source    string      `json:"source,omitempty"`
	Timestamp int64       `json:"timestamp,omitempty"` // unix seconds
	Resource  ResourceRef `json:"resource"`
	// Exceptions that caused a skip (or pass), from properties.exceptions.
	Exceptions []string `json:"exceptions,omitempty"`
}

type Summary struct {
	Pass  int `json:"pass"`
	Fail  int `json:"fail"`
	Warn  int `json:"warn"`
	Error int `json:"error"`
	Skip  int `json:"skip"`
}

func Summarize(results []Result) Summary {
	var s Summary
	for _, r := range results {
		switch r.Result {
		case "pass":
			s.Pass++
		case "fail":
			s.Fail++
		case "warn":
			s.Warn++
		case "error":
			s.Error++
		case "skip":
			s.Skip++
		}
	}
	return s
}

type api struct {
	group, version, namespaced, cluster string
}

var apis = []api{
	{"wgpolicyk8s.io", "v1alpha2", "policyreports", "clusterpolicyreports"},
	{"openreports.io", "v1alpha1", "reports", "clusterreports"},
}

type objectRef struct {
	APIVersion string `json:"apiVersion"`
	Kind       string `json:"kind"`
	Namespace  string `json:"namespace"`
	Name       string `json:"name"`
}

func (o objectRef) toRef(defaultNS string) ResourceRef {
	group := ""
	if i := strings.Index(o.APIVersion, "/"); i >= 0 {
		group = o.APIVersion[:i]
	}
	ns := o.Namespace
	if ns == "" {
		ns = defaultNS
	}
	return ResourceRef{Group: group, Kind: o.Kind, Namespace: ns, Name: o.Name}
}

type rawResult struct {
	Policy    string `json:"policy"`
	Rule      string `json:"rule"`
	Result    string `json:"result"`
	Severity  string `json:"severity"`
	Category  string `json:"category"`
	Message   string `json:"message"`
	Source    string `json:"source"`
	Timestamp struct {
		Seconds int64 `json:"seconds"`
	} `json:"timestamp"`
	Resources  []objectRef       `json:"resources"`
	Properties map[string]string `json:"properties"`
}

type rawReport struct {
	Metadata struct {
		Name            string `json:"name"`
		Namespace       string `json:"namespace"`
		ResourceVersion string `json:"resourceVersion"`
	} `json:"metadata"`
	Scope   *objectRef  `json:"scope"`
	Results []rawResult `json:"results"`
}

type rawList struct {
	Items []rawReport `json:"items"`
}

// collector flattens reports into results, de-duplicating per resource/policy/rule.
type collector struct {
	keep func(ResourceRef) bool
	seen map[string]bool
	out  []Result
}

func newCollector(keep func(ResourceRef) bool) *collector {
	if keep == nil {
		keep = func(ResourceRef) bool { return true }
	}
	return &collector{keep: keep, seen: map[string]bool{}, out: []Result{}}
}

func (c *collector) add(rep rawReport) {
	for _, rr := range rep.Results {
		refs := rr.Resources
		if len(refs) == 0 && rep.Scope != nil {
			refs = []objectRef{*rep.Scope}
		}
		for _, o := range refs {
			ref := o.toRef(rep.Metadata.Namespace)
			if !c.keep(ref) {
				continue
			}
			k := ref.Key() + "|" + rr.Policy + "|" + rr.Rule
			if c.seen[k] {
				continue
			}
			c.seen[k] = true
			c.out = append(c.out, Result{
				Policy: rr.Policy, Rule: rr.Rule, Result: rr.Result,
				Severity: rr.Severity, Category: rr.Category, Message: rr.Message,
				Source: rr.Source, Timestamp: rr.Timestamp.Seconds, Resource: ref,
				Exceptions: splitList(rr.Properties["exceptions"]),
			})
		}
	}
}

func (c *collector) results() []Result {
	sortResults(c.out)
	return c.out
}

// Collect lists reports in the given namespaces (and cluster-scoped reports when
// includeCluster is set) from every report API that exists, and returns the
// results whose resource passes keep. Results are de-duplicated and sorted
// with the most severe outcome first.
func Collect(ctx context.Context, g Getter, namespaces []string, includeCluster bool, keep func(ResourceRef) bool) ([]Result, error) {
	c := newCollector(keep)
	var paths []string
	for _, a := range apis {
		base := "/apis/" + a.group + "/" + a.version
		for _, ns := range namespaces {
			paths = append(paths, base+"/namespaces/"+url.PathEscape(ns)+"/"+a.namespaced)
		}
		if includeCluster {
			paths = append(paths, base+"/"+a.cluster)
		}
	}
	for _, p := range paths {
		var list rawList
		if err := g.Get(ctx, p, &list); err != nil {
			if errors.Is(err, kube.ErrNotFound) {
				continue // that report API is not installed
			}
			return nil, fmt.Errorf("list reports: %w", err)
		}
		for _, rep := range list.Items {
			c.add(rep)
		}
	}
	return c.results(), nil
}

func sortResults(out []Result) {
	sort.SliceStable(out, func(i, j int) bool {
		if ri, rj := rank(out[i].Result), rank(out[j].Result); ri != rj {
			return ri < rj
		}
		if ki, kj := out[i].Resource.Key(), out[j].Resource.Key(); ki != kj {
			return ki < kj
		}
		return out[i].Policy+out[i].Rule < out[j].Policy+out[j].Rule
	})
}

func rank(result string) int {
	switch result {
	case "fail":
		return 0
	case "error":
		return 1
	case "warn":
		return 2
	case "skip":
		return 3
	case "pass":
		return 4
	}
	return 5
}

func splitList(v string) []string {
	var out []string
	for _, s := range strings.Split(v, ",") {
		if s = strings.TrimSpace(s); s != "" {
			out = append(out, s)
		}
	}
	return out
}

// Parse flattens one policy report document (e.g. the Kyverno CLI's
// `apply --policy-report --output-format json` output) into results.
func Parse(data []byte) ([]Result, error) {
	var rep rawReport
	if err := json.Unmarshal(data, &rep); err != nil {
		return nil, err
	}
	c := newCollector(nil)
	c.add(rep)
	return c.results(), nil
}
