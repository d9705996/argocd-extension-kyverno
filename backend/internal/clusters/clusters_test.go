package clusters

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"github.com/kazmkorkmaz/argocd-extension-kyverno/backend/internal/kube"
	"github.com/kazmkorkmaz/argocd-extension-kyverno/backend/internal/reports"
)

type getterFunc func(string, any) error

func (f getterFunc) Get(_ context.Context, path string, out any) error {
	return f(path, out)
}

func TestResolveConfigMap(t *testing.T) {
	const endpoint = "https://remote.example"
	calls := 0
	local := getterFunc(func(path string, out any) error {
		calls++
		if path != "/api/v1/namespaces/discovery/configmaps?labelSelector=argocd-extension.io%2Fcluster%3Dtrue" {
			t.Fatalf("unexpected discovery path: %s", path)
		}
		return json.Unmarshal([]byte(`{"items":[{"metadata":{"name":"cluster-remote","resourceVersion":"1"},"data":{"name":"remote","server":"https://remote.example","config":"{\"execProviderConfig\":{\"command\":\"argocd-k8s-auth\",\"args\":[\"gcp\"]}}"}}]}`), out)
	})
	r := &Registry{
		Local: local, Remote: true, Namespace: "argocd", ConfigMapNamespace: "discovery",
		LocalNames: map[string]bool{"ctrl-uk": true},
		LocalName:  "ctrl-uk",
		NewClient: func(server string, cfg kube.RemoteConfig) (reports.Getter, error) {
			if server != endpoint || cfg.ExecProviderConfig == nil || cfg.ExecProviderConfig.Command != "argocd-k8s-auth" {
				t.Fatal("unexpected remote client configuration")
			}
			return local, nil
		},
	}
	ctx := context.Background()
	target, err := r.Resolve(ctx, "", "ctrl-uk")
	if err != nil || !target.Local || calls != 0 {
		t.Fatalf("local resolution: target=%+v err=%v calls=%d", target, err, calls)
	}
	for _, dest := range [][2]string{{"", "remote"}, {endpoint, ""}} {
		target, err = r.Resolve(ctx, dest[0], dest[1])
		if err != nil || target.Local || target.Name != "remote" || target.Server != endpoint {
			t.Fatalf("remote resolution: target=%+v err=%v", target, err)
		}
	}
	if calls != 1 {
		t.Fatalf("discovery lookups: got %d, want 1", calls)
	}
}

func TestConfigMapModeNeverReadsSecrets(t *testing.T) {
	for _, tc := range []struct {
		name         string
		discoveryErr error
		wantErr      error
	}{
		{name: "empty", wantErr: ErrUnknownCluster},
		{name: "forbidden", discoveryErr: errors.New("forbidden")},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := &Registry{
				Remote: true, Namespace: "argocd", ConfigMapNamespace: "discovery",
				Local: getterFunc(func(path string, out any) error {
					if path != "/api/v1/namespaces/discovery/configmaps?labelSelector=argocd-extension.io%2Fcluster%3Dtrue" {
						t.Fatalf("unexpected discovery path: %s", path)
					}

					if tc.discoveryErr != nil {
						return tc.discoveryErr
					}
					return json.Unmarshal([]byte(`{"items":[]}`), out)
				}),
			}
			wantErr := tc.wantErr
			if tc.discoveryErr != nil {
				wantErr = tc.discoveryErr
			}
			if _, err := r.Resolve(context.Background(), "", "remote"); !errors.Is(err, wantErr) {
				t.Fatalf("resolve error = %v, want %v", err, wantErr)
			}
		})
	}
}

func TestConfigMapSelectorAndLegacySecrets(t *testing.T) {
	tests := []struct {
		name      string
		namespace string
		selector  string
		path      string
		payload   string
	}{
		{
			name: "custom selector", namespace: "discovery", selector: "keda.argocd-extension.io/cluster=true",
			path:    "/api/v1/namespaces/discovery/configmaps?labelSelector=keda.argocd-extension.io%2Fcluster%3Dtrue",
			payload: `{"items":[{"metadata":{"name":"cluster","resourceVersion":"1"},"data":{"name":"remote","server":"https://remote.example","config":"{}"}}]}`,
		},
		{
			name:    "legacy secrets",
			path:    "/api/v1/namespaces/argocd/secrets?labelSelector=argocd.argoproj.io%2Fsecret-type%3Dcluster",
			payload: `{"items":[{"metadata":{"name":"cluster","resourceVersion":"1"},"data":{"name":"cmVtb3Rl","server":"aHR0cHM6Ly9yZW1vdGUuZXhhbXBsZQ==","config":"e30="}}]}`,
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			r := &Registry{
				Remote: true, Namespace: "argocd", ConfigMapNamespace: tc.namespace, ConfigMapSelector: tc.selector,
				Local: getterFunc(func(path string, out any) error {
					if path != tc.path {
						t.Fatalf("path = %q, want %q", path, tc.path)
					}
					return json.Unmarshal([]byte(tc.payload), out)
				}),
				NewClient: func(server string, _ kube.RemoteConfig) (reports.Getter, error) {
					if server != "https://remote.example" {
						t.Fatalf("server = %q", server)
					}
					return getterFunc(func(string, any) error { return nil }), nil
				},
			}
			target, err := r.Resolve(context.Background(), "", "remote")
			if err != nil || target.Name != "remote" {
				t.Fatalf("target = %+v, error = %v", target, err)
			}
		})
	}
}
