package server

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/kazmkorkmaz/argocd-extension-kyverno/backend/internal/clusters"
	"github.com/kazmkorkmaz/argocd-extension-kyverno/backend/internal/evaluate"
	"github.com/kazmkorkmaz/argocd-extension-kyverno/backend/internal/kube"
	"github.com/kazmkorkmaz/argocd-extension-kyverno/backend/internal/reports"
)

// fakeKube serves canned JSON per API path; unknown paths are 404.
type fakeKube map[string]string

func (f fakeKube) Get(_ context.Context, path string, out any) error {
	body, ok := f[path]
	if !ok {
		return kube.ErrNotFound
	}
	return json.Unmarshal([]byte(body), out)
}

const app = `{
  "metadata": {"name": "guestbook", "namespace": "argocd"},
  "spec": {"destination": {"server": "https://kubernetes.default.svc", "namespace": "guestbook"}},
  "status": {"resources": [
    {"group": "apps", "kind": "Deployment", "namespace": "guestbook", "name": "guestbook-ui"},
    {"group": "", "kind": "Service", "namespace": "guestbook", "name": "guestbook-ui"}
  ]}
}`

// One per-resource report (Kyverno >= 1.10 style, uses scope) for the
// Deployment, one for an unrelated Deployment, and one for a Pod.
const wgReports = `{"items": [
  {"metadata": {"namespace": "guestbook"},
   "scope": {"apiVersion": "apps/v1", "kind": "Deployment", "namespace": "guestbook", "name": "guestbook-ui"},
   "results": [
     {"policy": "require-requests-limits", "rule": "validate-resources", "result": "fail", "message": "CPU and memory resource requests and limits are required", "severity": "medium", "timestamp": {"seconds": 1700000000}},
     {"policy": "disallow-latest-tag", "rule": "validate-image-tag", "result": "pass"},
     {"policy": "require-run-as-nonroot", "rule": "validation", "result": "skip", "properties": {"exceptions": "allow-root", "process": "background scan"}}
   ]},
  {"metadata": {"namespace": "guestbook"},
   "scope": {"apiVersion": "apps/v1", "kind": "Deployment", "namespace": "guestbook", "name": "not-in-app"},
   "results": [{"policy": "require-requests-limits", "rule": "validate-resources", "result": "fail"}]},
  {"metadata": {"namespace": "guestbook"},
   "scope": {"apiVersion": "v1", "kind": "Pod", "namespace": "guestbook", "name": "guestbook-ui-abc"},
   "results": [{"policy": "require-run-as-nonroot", "rule": "run-as-non-root", "result": "fail"}]}
]}`

// Older aggregated style: resources listed per result, no scope.
const openReports = `{"items": [
  {"metadata": {"namespace": "guestbook"},
   "results": [
     {"policy": "require-labels", "rule": "check-for-labels", "result": "warn",
      "resources": [{"apiVersion": "v1", "kind": "Service", "namespace": "guestbook", "name": "guestbook-ui"}]}
   ]}
]}`

func newTestServer() *Server {
	return &Server{
		Kube: fakeKube{
			"/apis/argoproj.io/v1alpha1/namespaces/argocd/applications/guestbook": app,
			"/apis/wgpolicyk8s.io/v1alpha2/namespaces/guestbook/policyreports":    wgReports,
			"/apis/openreports.io/v1alpha1/namespaces/guestbook/reports":          openReports,
		},
		ClusterURLs:  ParseList(InClusterURL),
		ClusterNames: ParseList(InClusterName),
		Log:          slog.New(slog.NewTextHandler(io.Discard, nil)),
	}
}

func get(t *testing.T, s *Server, target string, headers map[string]string) (int, Response, string) {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, target, nil)
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, req)
	var resp Response
	_ = json.Unmarshal(rec.Body.Bytes(), &resp)
	return rec.Code, resp, rec.Body.String()
}

var appHeaders = map[string]string{
	"Argocd-Application-Name":   "argocd:guestbook",
	"Argocd-Target-Cluster-URL": InClusterURL,
}

func TestAppReports(t *testing.T) {
	code, resp, body := get(t, newTestServer(), "/api/v1/reports", appHeaders)
	if code != http.StatusOK {
		t.Fatalf("status %d: %s", code, body)
	}
	// Managed resources only: Deployment (fail+pass+skip) and Service (warn).
	if got := len(resp.Results); got != 4 {
		t.Fatalf("want 4 results, got %d: %s", got, body)
	}
	if skip := resp.Results[2]; skip.Result != "skip" || len(skip.Exceptions) != 1 || skip.Exceptions[0] != "allow-root" {
		t.Fatalf("skip result should name its exception: %+v", skip)
	}
	if resp.Summary.Fail != 1 || resp.Summary.Pass != 1 || resp.Summary.Warn != 1 {
		t.Fatalf("unexpected summary %+v", resp.Summary)
	}
	if resp.Results[0].Result != "fail" || resp.Results[0].Timestamp != 1700000000 {
		t.Fatalf("fail should sort first with its timestamp: %+v", resp.Results[0])
	}
}

func TestResourceReports(t *testing.T) {
	s := newTestServer()

	code, resp, body := get(t, s, "/api/v1/reports?group=apps&kind=Deployment&namespace=guestbook&name=guestbook-ui", appHeaders)
	if code != http.StatusOK || len(resp.Results) != 3 {
		t.Fatalf("deployment: status %d: %s", code, body)
	}

	// A Pod is not a managed resource but lives in the app's namespace.
	code, resp, body = get(t, s, "/api/v1/reports?kind=Pod&namespace=guestbook&name=guestbook-ui-abc", appHeaders)
	if code != http.StatusOK || len(resp.Results) != 1 || resp.Summary.Fail != 1 {
		t.Fatalf("pod: status %d: %s", code, body)
	}

	// Another namespace is outside the application.
	code, _, _ = get(t, s, "/api/v1/reports?kind=Pod&namespace=kube-system&name=coredns", appHeaders)
	if code != http.StatusForbidden {
		t.Fatalf("want 403 for foreign namespace, got %d", code)
	}
}

func TestRequestValidation(t *testing.T) {
	s := newTestServer()
	if code, _, _ := get(t, s, "/api/v1/reports", nil); code != http.StatusBadRequest {
		t.Fatalf("missing header: want 400, got %d", code)
	}
	if code, _, _ := get(t, s, "/api/v1/reports", map[string]string{"Argocd-Application-Name": "argocd:missing"}); code != http.StatusNotFound {
		t.Fatalf("unknown app: want 404, got %d", code)
	}
	// A header naming another cluster changes nothing: the Application's
	// destination (local here) decides.
	spoofed := map[string]string{"Argocd-Application-Name": "argocd:guestbook", "Argocd-Target-Cluster-URL": "https://remote:6443"}
	if code, resp, body := get(t, s, "/api/v1/reports", spoofed); code != http.StatusOK || resp.Cluster != InClusterName {
		t.Fatalf("local app with remote header: want 200 from in-cluster, got %d: %s", code, body)
	}
}

// The destination in the Application decides, not a request header: an app on
// another cluster must not get the local cluster's reports for a namespace
// that happens to have the same name.
func TestRemoteDestinationIsRejected(t *testing.T) {
	s := newTestServer()
	k := s.Kube.(fakeKube)
	k["/apis/argoproj.io/v1alpha1/namespaces/argocd/applications/edge"] = `{
	  "metadata": {"name": "edge", "namespace": "argocd"},
	  "spec": {"destination": {"name": "edge-demo", "namespace": "guestbook"}},
	  "status": {"resources": [{"group": "apps", "kind": "Deployment", "namespace": "guestbook", "name": "guestbook-ui"}]}}`
	k["/apis/argoproj.io/v1alpha1/namespaces/argocd/applications/byname"] = `{
	  "metadata": {"name": "byname", "namespace": "argocd"},
	  "spec": {"destination": {"name": "in-cluster", "namespace": "guestbook"}},
	  "status": {"resources": [{"group": "apps", "kind": "Deployment", "namespace": "guestbook", "name": "guestbook-ui"}]}}`

	// No cluster header at all, as Argo CD sent in practice.
	if code, _, body := get(t, s, "/api/v1/reports", map[string]string{"Argocd-Application-Name": "argocd:edge"}); code != http.StatusNotImplemented {
		t.Fatalf("remote app by name: want 501, got %d: %s", code, body)
	}
	if code, _, body := get(t, s, "/api/v1/reports", map[string]string{"Argocd-Application-Name": "argocd:byname"}); code != http.StatusOK {
		t.Fatalf("in-cluster by name: want 200, got %d: %s", code, body)
	}
}

// With remote support on, an app on another cluster is served from that
// cluster's API, reached with the credentials of its Argo CD cluster secret,
// and never from the local cluster.
func TestRemoteCluster(t *testing.T) {
	s := newTestServer()
	local := s.Kube.(fakeKube)
	local["/apis/argoproj.io/v1alpha1/namespaces/argocd/applications/edge"] = `{
	  "metadata": {"name": "edge", "namespace": "argocd"},
	  "spec": {"destination": {"name": "edge-demo", "namespace": "guestbook"}},
	  "status": {"resources": [{"group": "", "kind": "Service", "namespace": "guestbook", "name": "guestbook-ui"}]}}`
	local["/apis/argoproj.io/v1alpha1/namespaces/argocd/applications/exec"] = `{
	  "metadata": {"name": "exec", "namespace": "argocd"},
	  "spec": {"destination": {"server": "https://gke.example", "namespace": "guestbook"}}}`
	// secret data is base64: name=edge-demo, server=https://edge:6443, config={"bearerToken":"t"}
	local["/api/v1/namespaces/argocd/secrets?labelSelector=argocd.argoproj.io%2Fsecret-type%3Dcluster"] = `{"items": [
	  {"metadata": {"name": "cluster-edge", "resourceVersion": "1"},
	   "data": {"name": "ZWRnZS1kZW1v", "server": "aHR0cHM6Ly9lZGdlOjY0NDM=", "config": "eyJiZWFyZXJUb2tlbiI6InQifQ=="}},
	  {"metadata": {"name": "cluster-gke", "resourceVersion": "1"},
	   "data": {"name": "Z2tl", "server": "aHR0cHM6Ly9na2UuZXhhbXBsZQ==", "config": "eyJleGVjUHJvdmlkZXJDb25maWciOnsiY29tbWFuZCI6ImFyZ29jZC1rOHMtYXV0aCJ9fQ=="}}
	]}`
	remote := fakeKube{
		"/apis/wgpolicyk8s.io/v1alpha2/namespaces/guestbook/policyreports": `{"items": [
		  {"metadata": {"namespace": "guestbook"},
		   "scope": {"apiVersion": "v1", "kind": "Service", "namespace": "guestbook", "name": "guestbook-ui"},
		   "results": [{"policy": "remote-only", "result": "fail"}]}]}`,
		"/apis/policies.kyverno.io/v1/validatingpolicies": `{"items": [{"metadata": {"name": "remote-only"}, "spec": {}}]}`,
	}
	var gotServer, gotToken string
	s.Clusters = &clusters.Registry{
		Local: local, LocalURLs: s.ClusterURLs, LocalNames: s.ClusterNames, LocalName: InClusterName,
		Remote: true, Namespace: "argocd",
		NewClient: func(server string, cfg kube.RemoteConfig) (reports.Getter, error) {
			if cfg.ExecProviderConfig != nil {
				return nil, kube.ErrUnsupportedAuth
			}
			gotServer, gotToken = server, cfg.BearerToken
			return remote, nil
		},
	}

	code, resp, body := get(t, s, "/api/v1/reports", map[string]string{"Argocd-Application-Name": "argocd:edge"})
	if code != http.StatusOK || resp.Cluster != "edge-demo" || len(resp.Results) != 1 || resp.Results[0].Policy != "remote-only" {
		t.Fatalf("remote reports: status %d: %s", code, body)
	}
	if gotServer != "https://edge:6443" || gotToken != "t" {
		t.Fatalf("remote client built with %q / %q", gotServer, gotToken)
	}

	req := httptest.NewRequest(http.MethodGet, "/api/v1/inventory", nil)
	req.Header.Set("Argocd-Application-Name", "argocd:edge")
	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, req)
	var inv InventoryResponse
	_ = json.Unmarshal(rec.Body.Bytes(), &inv)
	if rec.Code != http.StatusOK || inv.Cluster != "edge-demo" || len(inv.Policies) != 1 {
		t.Fatalf("remote inventory: status %d: %s", rec.Code, rec.Body.String())
	}

	// Credentials the backend can't use are reported, not retried as local.
	if code, _, body := get(t, s, "/api/v1/reports", map[string]string{"Argocd-Application-Name": "argocd:exec"}); code != http.StatusNotImplemented {
		t.Fatalf("exec auth: want 501, got %d: %s", code, body)
	}
	// Local apps still read the local cluster.
	if code, resp, body := get(t, s, "/api/v1/reports", appHeaders); code != http.StatusOK || resp.Cluster != InClusterName || len(resp.Results) != 4 {
		t.Fatalf("local app: status %d: %s", code, body)
	}
}

// The pre-sync check: manifests go to the CLI (a fake here), results come
// back with the policy's actions and whether they are new.
func TestEvaluate(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("fake CLI is a shell script")
	}
	s := newTestServer()
	k := s.Kube.(fakeKube)
	k["/apis/policies.kyverno.io/v1/validatingpolicies"] = `{"items": [
	  {"metadata": {"name": "require-requests-limits"}, "spec": {"validationActions": ["Deny"]}},
	  {"metadata": {"name": "disallow-latest-tag"}, "spec": {"validationActions": ["Audit"]}}]}`

	// Fake CLI: checks it got the files, prints a report. guestbook-ui already
	// fails require-requests-limits (see wgReports); disallow-latest-tag is new.
	dir := t.TempDir()
	cli := filepath.Join(dir, "kyverno")
	script := `#!/bin/sh
grep -q '"kind":"Deployment"' "$4" || { echo "no resources" >&2; exit 2; }
grep -q '"kind":"ValidatingPolicy"' "$2" || { echo "no policies" >&2; exit 2; }
grep -q 'Secret' "$4" && { echo "secret leaked" >&2; exit 2; }
grep -q '"metadata":{"name":"guestbook-ui","namespace":"guestbook"}' "$4" || { echo "namespace not set" >&2; exit 2; }
cat <<'JSON'
{"results": [
 {"policy": "require-requests-limits", "rule": "validation", "result": "fail", "resources": [{"apiVersion": "apps/v1", "kind": "Deployment", "namespace": "guestbook", "name": "guestbook-ui"}]},
 {"policy": "disallow-latest-tag", "rule": "validation", "result": "fail", "resources": [{"apiVersion": "apps/v1", "kind": "Deployment", "namespace": "guestbook", "name": "guestbook-ui"}]}
]}
JSON
exit 1
`
	if err := os.WriteFile(cli, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	s.Eval = evaluate.NewRunner(cli, 1, 10*time.Second)

	body := `{"manifests": [
	  "{\"apiVersion\": \"apps/v1\", \"kind\": \"Deployment\", \"metadata\": {\"name\": \"guestbook-ui\"}}",
	  "{\"apiVersion\": \"v1\", \"kind\": \"Secret\", \"metadata\": {\"name\": \"creds\", \"namespace\": \"guestbook\"}, \"data\": {\"p\": \"eA==\"}}"]}`
	req := httptest.NewRequest(http.MethodPost, "/api/v1/evaluate", strings.NewReader(body))
	req.Header.Set("Argocd-Application-Name", "argocd:guestbook")
	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
	}
	var resp EvaluateResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.Resources != 1 || len(resp.Skipped) != 1 || resp.Policies != 2 || len(resp.Results) != 2 {
		t.Fatalf("unexpected response: %s", rec.Body.String())
	}
	for _, r := range resp.Results {
		switch r.Policy {
		case "require-requests-limits":
			if r.New || r.Actions[0] != "Deny" {
				t.Fatalf("existing Deny violation: %+v", r)
			}
		case "disallow-latest-tag":
			if !r.New || r.Actions[0] != "Audit" {
				t.Fatalf("new Audit violation: %+v", r)
			}
		}
	}

	// Without the CLI the endpoint says so.
	s.Eval = evaluate.NewRunner(filepath.Join(dir, "missing"), 1, time.Second)
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/v1/evaluate", strings.NewReader(body))
	req.Header.Set("Argocd-Application-Name", "argocd:guestbook")
	s.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusNotImplemented {
		t.Fatalf("no CLI: want 501, got %d", rec.Code)
	}
}
