// Package clusters resolves an Argo CD destination to a Kubernetes client: the
// cluster the backend runs in, or a remote cluster through configuration
// stored in ConfigMaps or legacy Argo CD cluster Secrets.
package clusters

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"sort"
	"sync"
	"time"

	"github.com/kazmkorkmaz/argocd-extension-kyverno/backend/internal/kube"
	"github.com/kazmkorkmaz/argocd-extension-kyverno/backend/internal/reports"
)

var (
	// ErrRemoteDisabled: the destination is another cluster and remote support is off.
	ErrRemoteDisabled = errors.New("remote clusters are not enabled in the Kyverno extension backend")
	// ErrUnknownCluster: no configured cluster matches the destination.
	ErrUnknownCluster = errors.New("cluster is not configured in the Kyverno extension backend")
)

const secretTypeLabel = "argocd.argoproj.io/secret-type=cluster"
const configMapLabel = "argocd-extension.io/cluster=true"

// Target is the cluster an application is deployed to.
type Target struct {
	Name   string // as Argo CD names it, e.g. "in-cluster", "edge-demo"
	Server string
	Local  bool
	Kube   reports.Getter
}

// Registry resolves destinations. Safe for concurrent use.
type Registry struct {
	Local      reports.Getter  // the cluster the backend runs in
	LocalURLs  map[string]bool // how destinations refer to it by server URL
	LocalNames map[string]bool // ... and by cluster name
	LocalName  string          // display name of the local cluster

	Remote             bool
	Namespace          string // Argo CD's namespace for legacy Secret discovery
	ConfigMapNamespace string // when set, use ConfigMaps instead of Secrets
	ConfigMapSelector  string // optional label selector for ConfigMap discovery
	TTL                time.Duration

	// NewClient builds a remote client; tests replace it. Default kube.NewRemote.
	NewClient func(server string, cfg kube.RemoteConfig) (reports.Getter, error)
	// Now is replaceable in tests.
	Now func() time.Time

	mu      sync.Mutex
	fetched time.Time
	configs []clusterConfig
	clients map[string]cached // by source object name
}

type clusterConfig struct {
	name, server, clusterName, version string
	config                             []byte
}

type cached struct {
	version string
	client  reports.Getter
	err     error
}

// Resolve returns the cluster for a destination given by server URL or name
// (Argo CD sets exactly one of them).
func (r *Registry) Resolve(ctx context.Context, server, name string) (*Target, error) {
	if (server != "" && r.LocalURLs[server]) || (server == "" && name != "" && r.LocalNames[name]) {
		return &Target{Name: r.LocalName, Server: server, Local: true, Kube: r.Local}, nil
	}
	label := name
	if label == "" {
		label = server
	}
	if !r.Remote {
		return nil, fmt.Errorf("%w (target: %s)", ErrRemoteDisabled, label)
	}
	configs, err := r.list(ctx)
	if err != nil {
		return nil, err
	}
	for _, s := range configs {
		if (server != "" && s.server == server) || (server == "" && s.clusterName == name) {
			c, err := r.client(s)
			if err != nil {
				return nil, fmt.Errorf("cluster %s: %w", s.clusterName, err)
			}
			return &Target{Name: s.clusterName, Server: s.server, Kube: c}, nil
		}
	}
	return nil, fmt.Errorf("%w (target: %s)", ErrUnknownCluster, label)
}

func (r *Registry) list(ctx context.Context) ([]clusterConfig, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	now := r.now()
	if r.configs != nil && now.Sub(r.fetched) < r.ttl() {
		return r.configs, nil
	}
	var out []clusterConfig
	var err error
	if r.ConfigMapNamespace != "" {
		selector := r.ConfigMapSelector
		if selector == "" {
			selector = configMapLabel
		}
		out, err = listConfigs[string](ctx, r.Local, r.ConfigMapNamespace, "configmaps", selector)
	} else {
		out, err = listConfigs[[]byte](ctx, r.Local, r.Namespace, "secrets", secretTypeLabel)
	}
	if err != nil {
		return nil, err
	}
	sort.Slice(out, func(i, j int) bool { return out[i].name < out[j].name })
	r.configs, r.fetched = out, now
	return out, nil
}

func listConfigs[T string | []byte](ctx context.Context, client reports.Getter, namespace, resource, label string) ([]clusterConfig, error) {
	var l struct {
		Items []struct {
			Metadata struct {
				Name            string `json:"name"`
				ResourceVersion string `json:"resourceVersion"`
			} `json:"metadata"`
			Data map[string]T `json:"data"`
		} `json:"items"`
	}
	path := "/api/v1/namespaces/" + url.PathEscape(namespace) + "/" + resource + "?labelSelector=" + url.QueryEscape(label)
	if err := client.Get(ctx, path, &l); err != nil {
		return nil, fmt.Errorf("list cluster %s: %w", resource, err)
	}
	out := make([]clusterConfig, 0, len(l.Items))
	for _, it := range l.Items {
		out = append(out, clusterConfig{
			name:        it.Metadata.Name,
			version:     it.Metadata.ResourceVersion,
			server:      string(it.Data["server"]),
			clusterName: string(it.Data["name"]),
			config:      []byte(it.Data["config"]),
		})
	}
	return out, nil
}

// client returns the cached client, rebuilt when the source object changes.
func (r *Registry) client(s clusterConfig) (reports.Getter, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if c, ok := r.clients[s.name]; ok && c.version == s.version {
		return c.client, c.err
	}
	var cfg kube.RemoteConfig
	var c reports.Getter
	err := json.Unmarshal(s.config, &cfg)
	if len(s.config) == 0 {
		err = errors.New("cluster has no config")
	}
	if err == nil {
		newClient := r.NewClient
		if newClient == nil {
			newClient = func(server string, cfg kube.RemoteConfig) (reports.Getter, error) { return kube.NewRemote(server, cfg) }
		}
		c, err = newClient(s.server, cfg)
	}
	if r.clients == nil {
		r.clients = map[string]cached{}
	}
	r.clients[s.name] = cached{version: s.version, client: c, err: err}
	return c, err
}

func (r *Registry) now() time.Time {
	if r.Now != nil {
		return r.Now()
	}
	return time.Now()
}

func (r *Registry) ttl() time.Duration {
	if r.TTL > 0 {
		return r.TTL
	}
	return 30 * time.Second
}
