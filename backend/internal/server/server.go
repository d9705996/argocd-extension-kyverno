// Package server exposes the HTTP API that Argo CD's proxy extension forwards
// /extensions/kyverno/* requests to.
//
// Trust model: Argo CD authenticates the user and checks that they may `get`
// the application and `invoke` the extension before forwarding, then sets the
// Argocd-* headers. The backend therefore must only be reachable from
// argocd-server (see the NetworkPolicy in deploy/).
package server

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/kazmkorkmaz/argocd-extension-kyverno/backend/internal/argocd"
	"github.com/kazmkorkmaz/argocd-extension-kyverno/backend/internal/clusters"
	"github.com/kazmkorkmaz/argocd-extension-kyverno/backend/internal/evaluate"
	"github.com/kazmkorkmaz/argocd-extension-kyverno/backend/internal/inventory"
	"github.com/kazmkorkmaz/argocd-extension-kyverno/backend/internal/kube"
	"github.com/kazmkorkmaz/argocd-extension-kyverno/backend/internal/reports"
)

const (
	headerApp     = "Argocd-Application-Name"
	InClusterURL  = "https://kubernetes.default.svc"
	InClusterName = "in-cluster"
)

type Server struct {
	// The cluster the backend runs in (Argo CD's cluster). Applications are
	// always read here.
	Kube reports.Getter
	// How Argo CD destinations refer to that cluster: by server URL or name.
	ClusterURLs  map[string]bool
	ClusterNames map[string]bool
	// Resolves an application's destination to the cluster to read reports
	// from. When nil, only the local cluster is served (remote apps get 501).
	Clusters *clusters.Registry
	// Runs the Kyverno CLI for the pre-sync check; nil disables it.
	Eval *evaluate.Runner
	// Keep each cluster's reports in memory (list + watch) instead of
	// listing them on every request.
	CacheReports bool
	Log          *slog.Logger

	once     sync.Once
	cacheMu  sync.Mutex
	caches   map[string]*clusterCache
	invMu    sync.Mutex
	invCache map[string]invEntry
}

type clusterCache struct {
	getter reports.Getter // the client the cache was built with
	cache  *reports.Cache
}

type invEntry struct {
	at  time.Time
	inv *inventory.Inventory
}

const (
	cacheIdle    = 30 * time.Minute // stop watching a cluster nobody looks at
	inventoryTTL = 15 * time.Second
)

type Response struct {
	Application string               `json:"application"`
	Cluster     string               `json:"cluster"`
	Resource    *reports.ResourceRef `json:"resource,omitempty"`
	Summary     reports.Summary      `json:"summary"`
	Results     []reports.Result     `json:"results"`
}

type errorBody struct {
	Error string `json:"error"`
}

func (s *Server) Handler() http.Handler {
	s.once.Do(func() {
		if s.Clusters == nil {
			s.Clusters = &clusters.Registry{Local: s.Kube, LocalURLs: s.ClusterURLs, LocalNames: s.ClusterNames, LocalName: s.LocalClusterName()}
		}
		if s.CacheReports {
			go s.stopIdleCaches()
		}
	})
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		if _, err := w.Write([]byte("ok")); err != nil {
			slog.Error("write health response", "err", err)
		}
	})
	mux.HandleFunc("GET /api/v1/reports", s.reports)
	mux.HandleFunc("GET /api/v1/inventory", s.inventory)
	mux.HandleFunc("POST /api/v1/evaluate", s.evaluate)
	return mux
}

// InventoryResponse lists the policies and exceptions of one cluster.
type InventoryResponse struct {
	Cluster string `json:"cluster"`
	*inventory.Inventory
}

// inventory returns every Kyverno policy and policy exception in the cluster
// the application is deployed to. These are cluster-level governance objects:
// anyone allowed to invoke the extension for an app on that cluster sees all
// of them. Argo CD authorizes proxy calls through an application, which also
// names the cluster.
func (s *Server) inventory(w http.ResponseWriter, r *http.Request) {
	_, target, ok := s.appTarget(w, r)
	if !ok {
		return
	}
	inv, err := s.loadInventory(r.Context(), target)
	if err != nil {
		s.Log.Error("load inventory", "cluster", target.Name, "err", err)
		s.clusterFail(w, target, "could not read policies from cluster "+target.Name, err)
		return
	}
	writeJSON(w, http.StatusOK, InventoryResponse{Cluster: target.Name, Inventory: inv})
}

// appTarget reads the application named in the request header and resolves
// the cluster it is deployed to. On failure it writes the error response.
func (s *Server) appTarget(w http.ResponseWriter, r *http.Request) (*argocd.Application, *clusters.Target, bool) {
	appNS, appName, err := argocd.ParseAppHeader(r.Header.Get(headerApp))
	if err != nil {
		s.fail(w, http.StatusBadRequest, err.Error())
		return nil, nil, false
	}
	app, err := argocd.Get(r.Context(), s.Kube, appNS, appName)
	if err != nil {
		if errors.Is(err, kube.ErrNotFound) {
			s.fail(w, http.StatusNotFound, "application not found")
			return nil, nil, false
		}
		s.Log.Error("get application", "app", appNS+"/"+appName, "err", err)
		s.fail(w, http.StatusBadGateway, "could not read application")
		return nil, nil, false
	}
	// The Application's own destination decides the cluster, never a header.
	d := app.Spec.Destination
	target, err := s.Clusters.Resolve(r.Context(), d.Server, d.Name)
	if err != nil {
		switch {
		case errors.Is(err, clusters.ErrRemoteDisabled), errors.Is(err, clusters.ErrUnknownCluster), errors.Is(err, kube.ErrUnsupportedAuth):
			s.fail(w, http.StatusNotImplemented, err.Error())
		default:
			s.Log.Error("resolve cluster", "app", appNS+"/"+appName, "err", err)
			s.fail(w, http.StatusBadGateway, "could not connect to the application's cluster")
		}
		return nil, nil, false
	}
	return app, target, true
}

// LocalClusterName is how Argo CD names the cluster the backend runs in.
func (s *Server) LocalClusterName() string {
	if s.ClusterNames[InClusterName] || len(s.ClusterNames) == 0 {
		return InClusterName
	}
	names := make([]string, 0, len(s.ClusterNames))
	for n := range s.ClusterNames {
		names = append(names, n)
	}
	sort.Strings(names)
	return names[0]
}

// reports returns the policy results for the whole application, or for one of
// its resources when group/kind/namespace/name query parameters are given.
func (s *Server) reports(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	app, cluster, ok := s.appTarget(w, r)
	if !ok {
		return
	}

	managed := map[string]bool{}
	hasClusterScoped := false
	for _, m := range app.Managed() {
		managed[m.Key()] = true
		if m.Namespace == "" {
			hasClusterScoped = true
		}
	}
	appNamespaces := app.Namespaces()

	q := r.URL.Query()
	resp := Response{Application: app.Metadata.Namespace + "/" + app.Metadata.Name, Cluster: cluster.Name}
	var results []reports.Result
	var err error

	if q.Get("kind") != "" || q.Get("name") != "" {
		target := reports.ResourceRef{Group: q.Get("group"), Kind: q.Get("kind"), Namespace: q.Get("namespace"), Name: q.Get("name")}
		if target.Kind == "" || target.Name == "" {
			s.fail(w, http.StatusBadRequest, "kind and name are required")
			return
		}
		// The user is authorized for this application only: allow its managed
		// resources, and resources in its namespaces (Pods, ReplicaSets, ...
		// that Argo CD shows as children but does not list as managed).
		if !managed[target.Key()] && (target.Namespace == "" || !contains(appNamespaces, target.Namespace)) {
			s.fail(w, http.StatusForbidden, "resource does not belong to this application")
			return
		}
		var nss []string
		if target.Namespace != "" {
			nss = []string{target.Namespace}
		}
		results, err = s.collect(ctx, cluster, nss, target.Namespace == "", func(ref reports.ResourceRef) bool {
			return ref.Key() == target.Key()
		})
		resp.Resource = &target
	} else {
		results, err = s.collect(ctx, cluster, appNamespaces, hasClusterScoped, func(ref reports.ResourceRef) bool {
			return managed[ref.Key()]
		})
	}
	if err != nil {
		s.Log.Error("collect reports", "app", resp.Application, "cluster", cluster.Name, "err", err)
		s.clusterFail(w, cluster, "could not read policy reports from cluster "+cluster.Name, err)
		return
	}
	resp.Results = results
	resp.Summary = reports.Summarize(results)
	writeJSON(w, http.StatusOK, resp)
}

func contains(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

func (s *Server) fail(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, errorBody{Error: msg})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// ParseList turns a comma separated list into a set.
func ParseList(v string) map[string]bool {
	set := map[string]bool{}
	for _, u := range strings.Split(v, ",") {
		if u = strings.TrimSpace(u); u != "" {
			set[u] = true
		}
	}
	return set
}

const (
	maxEvalBody      = 8 << 20 // bytes
	maxEvalManifests = 2000
)

// EvaluateRequest carries an application's desired manifests, as Argo CD's
// GET /api/v1/applications/{name}/manifests returns them (JSON strings).
type EvaluateRequest struct {
	Manifests []string `json:"manifests"`
}

type EvalResult struct {
	reports.Result
	// Validation actions of the policy on the cluster: Deny rejects the
	// request at admission, Audit / Warn let it through.
	Actions []string `json:"actions,omitempty"`
	// Not a violation now (for this resource and policy), but would be
	// after the sync.
	New bool `json:"new,omitempty"`
}

type EvaluateResponse struct {
	Application string          `json:"application"`
	Cluster     string          `json:"cluster"`
	Resources   int             `json:"resources"` // manifests evaluated
	Skipped     []string        `json:"skipped"`   // manifests left out (e.g. Secrets), as kind/name
	Policies    int             `json:"policies"`  // validating policies evaluated
	Summary     reports.Summary `json:"summary"`
	Results     []EvalResult    `json:"results"`
}

// evaluate checks the desired state of an application against its cluster's
// validating policies with the Kyverno CLI, offline, and marks which results
// would block a sync and which are new compared to the live reports. The
// manifests come from the user's browser, read from Argo CD with the user's
// own rights; the backend only evaluates them and never applies anything.
func (s *Server) evaluate(w http.ResponseWriter, r *http.Request) {
	if !s.Eval.Available() {
		s.fail(w, http.StatusNotImplemented, evaluate.ErrNoCLI.Error())
		return
	}
	app, cluster, ok := s.appTarget(w, r)
	if !ok {
		return
	}
	var req EvaluateRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxEvalBody)).Decode(&req); err != nil {
		s.fail(w, http.StatusBadRequest, "invalid request body: "+err.Error())
		return
	}
	if len(req.Manifests) > maxEvalManifests {
		s.fail(w, http.StatusRequestEntityTooLarge, "too many manifests")
		return
	}
	resp := EvaluateResponse{Application: app.Metadata.Namespace + "/" + app.Metadata.Name, Cluster: cluster.Name, Skipped: []string{}, Results: []EvalResult{}}
	var resources []evaluate.Object
	for _, m := range req.Manifests {
		var o evaluate.Object
		if err := json.Unmarshal([]byte(m), &o); err != nil || o == nil {
			s.fail(w, http.StatusBadRequest, "a manifest is not a JSON object")
			return
		}
		kind, _ := o["kind"].(string)
		md, _ := o["metadata"].(map[string]any)
		name, _ := md["name"].(string)
		if kind == "" || name == "" {
			continue
		}
		// Secrets: their values have no business in a policy check, and
		// Argo CD masks them anyway.
		if kind == "Secret" {
			resp.Skipped = append(resp.Skipped, kind+"/"+name)
			continue
		}
		setNamespace(o, kind, name, app)
		resources = append(resources, o)
	}
	resp.Resources = len(resources)

	ctx := r.Context()
	policies, exceptions, err := evaluate.Policies(ctx, cluster.Kube)
	if err != nil {
		s.Log.Error("load policies for evaluation", "cluster", cluster.Name, "err", err)
		s.clusterFail(w, cluster, "could not read policies from cluster "+cluster.Name, err)
		return
	}
	resp.Policies = len(policies)
	results, err := s.Eval.Run(ctx, policies, exceptions, resources)
	if err != nil {
		status := http.StatusBadGateway
		if errors.Is(err, evaluate.ErrBusy) {
			status = http.StatusServiceUnavailable
		}
		s.Log.Error("evaluate", "app", resp.Application, "err", err)
		s.fail(w, status, err.Error())
		return
	}

	// Violations now, for the same resources, to tell new ones apart.
	current := map[string]bool{}
	if live, err := s.collect(ctx, cluster, app.Namespaces(), true, nil); err == nil {
		for _, l := range live {
			if isViolation(l.Result) {
				current[l.Resource.Key()+"|"+l.Policy] = true
			}
		}
	} else {
		s.Log.Warn("live reports for comparison", "app", resp.Application, "err", err)
	}
	actions := evaluate.Actions(policies)
	for _, res := range results {
		e := EvalResult{Result: res, Actions: actions[res.Policy]}
		e.New = isViolation(res.Result) && !current[res.Resource.Key()+"|"+res.Policy]
		resp.Results = append(resp.Results, e)
	}
	resp.Summary = reports.Summarize(results)
	writeJSON(w, http.StatusOK, resp)
}

func isViolation(result string) bool {
	return result == "fail" || result == "error" || result == "warn"
}

// Cluster-scoped kinds that commonly appear in applications.
var clusterScoped = map[string]bool{
	"Namespace": true, "ClusterRole": true, "ClusterRoleBinding": true, "CustomResourceDefinition": true,
	"PersistentVolume": true, "StorageClass": true, "PriorityClass": true, "IngressClass": true, "RuntimeClass": true,
	"ValidatingWebhookConfiguration": true, "MutatingWebhookConfiguration": true, "APIService": true,
	"ValidatingAdmissionPolicy": true, "ValidatingAdmissionPolicyBinding": true, "ClusterIssuer": true,
	"ValidatingPolicy": true, "MutatingPolicy": true, "GeneratingPolicy": true, "DeletingPolicy": true, "ImageValidatingPolicy": true,
}

// setNamespace fills metadata.namespace the way Argo CD does when it applies
// a manifest without one: the namespace Argo CD tracks for the resource, else
// the application's destination namespace (namespaced kinds only).
func setNamespace(o map[string]any, kind, name string, app *argocd.Application) {
	md, _ := o["metadata"].(map[string]any)
	if ns, _ := md["namespace"].(string); ns != "" {
		return
	}
	apiVersion, _ := o["apiVersion"].(string)
	group := ""
	if i := strings.Index(apiVersion, "/"); i >= 0 {
		group = apiVersion[:i]
	}
	for _, r := range app.Status.Resources {
		if r.Group == group && r.Kind == kind && r.Name == name {
			if r.Namespace != "" {
				md["namespace"] = r.Namespace
			}
			return
		}
	}
	if ns := app.Spec.Destination.Namespace; ns != "" && !clusterScoped[kind] {
		md["namespace"] = ns
	}
}

// collect reads the reports of a cluster, from its cache when enabled.
func (s *Server) collect(ctx context.Context, t *clusters.Target, namespaces []string, includeCluster bool, keep func(reports.ResourceRef) bool) ([]reports.Result, error) {
	if c := s.reportCache(t); c != nil {
		return c.Collect(ctx, namespaces, includeCluster, keep)
	}
	return reports.Collect(ctx, t.Kube, namespaces, includeCluster, keep)
}

func (s *Server) reportCache(t *clusters.Target) *reports.Cache {
	if !s.CacheReports {
		return nil
	}
	key := t.Name + "|" + t.Server
	s.cacheMu.Lock()
	defer s.cacheMu.Unlock()
	if s.caches == nil {
		s.caches = map[string]*clusterCache{}
	}
	if cc, ok := s.caches[key]; ok {
		if cc.getter == t.Kube {
			return cc.cache
		}
		// The cluster's credentials changed: rebuild with the new client.
		if cc.cache != nil {
			cc.cache.Stop()
		}
	}
	c := reports.NewCache(t.Kube, s.Log)
	s.caches[key] = &clusterCache{getter: t.Kube, cache: c}
	if c != nil {
		s.Log.Info("report cache started", "cluster", t.Name)
	}
	return c
}

func (s *Server) stopIdleCaches() {
	for range time.Tick(5 * time.Minute) {
		s.cacheMu.Lock()
		for k, cc := range s.caches {
			if cc.cache != nil && time.Since(cc.cache.IdleSince()) > cacheIdle {
				cc.cache.Stop()
				delete(s.caches, k)
				s.Log.Info("report cache stopped (idle)", "cluster", k)
			}
		}
		s.cacheMu.Unlock()
	}
}

// loadInventory caches a cluster's inventory briefly: every page load asks
// each cluster once, and policies change rarely.
func (s *Server) loadInventory(ctx context.Context, t *clusters.Target) (*inventory.Inventory, error) {
	key := t.Name + "|" + t.Server
	s.invMu.Lock()
	if e, ok := s.invCache[key]; ok && time.Since(e.at) < inventoryTTL {
		s.invMu.Unlock()
		return e.inv, nil
	}
	s.invMu.Unlock()
	inv, err := inventory.Load(ctx, t.Kube)
	if err != nil {
		return nil, err
	}
	s.invMu.Lock()
	if s.invCache == nil {
		s.invCache = map[string]invEntry{}
	}
	s.invCache[key] = invEntry{at: time.Now(), inv: inv}
	s.invMu.Unlock()
	return inv, nil
}

// clusterFail reports a failed cluster read. Credential plugin problems are
// configuration the user can act on (501 with the reason); anything else is
// a 502 without internal details.
func (s *Server) clusterFail(w http.ResponseWriter, t *clusters.Target, msg string, err error) {
	if errors.Is(err, kube.ErrUnsupportedAuth) {
		s.fail(w, http.StatusNotImplemented, "cluster "+t.Name+": "+err.Error())
		return
	}
	s.fail(w, http.StatusBadGateway, msg)
}
