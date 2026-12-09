// Package argocd reads the Application an extension request is made for.
package argocd

import (
	"context"
	"fmt"
	"net/url"
	"sort"
	"strings"

	"github.com/kazmkorkmaz/argocd-extension-kyverno/backend/internal/reports"
)

type Application struct {
	Metadata struct {
		Name      string `json:"name"`
		Namespace string `json:"namespace"`
	} `json:"metadata"`
	Spec struct {
		Destination struct {
			Server    string `json:"server"`
			Name      string `json:"name"`
			Namespace string `json:"namespace"`
		} `json:"destination"`
	} `json:"spec"`
	Status struct {
		Resources []struct {
			Group     string `json:"group"`
			Kind      string `json:"kind"`
			Namespace string `json:"namespace"`
			Name      string `json:"name"`
		} `json:"resources"`
	} `json:"status"`
}

// ParseAppHeader parses the Argocd-Application-Name header ("<namespace>:<name>").
func ParseAppHeader(v string) (namespace, name string, err error) {
	ns, n, ok := strings.Cut(v, ":")
	if !ok || ns == "" || n == "" {
		return "", "", fmt.Errorf("invalid Argocd-Application-Name header %q, want <namespace>:<name>", v)
	}
	return ns, n, nil
}

func Get(ctx context.Context, g reports.Getter, namespace, name string) (*Application, error) {
	var app Application
	path := "/apis/argoproj.io/v1alpha1/namespaces/" + url.PathEscape(namespace) + "/applications/" + url.PathEscape(name)
	if err := g.Get(ctx, path, &app); err != nil {
		return nil, err
	}
	return &app, nil
}

// Managed returns the resources Argo CD manages for the app.
func (a *Application) Managed() []reports.ResourceRef {
	out := make([]reports.ResourceRef, 0, len(a.Status.Resources))
	for _, r := range a.Status.Resources {
		out = append(out, reports.ResourceRef{Group: r.Group, Kind: r.Kind, Namespace: r.Namespace, Name: r.Name})
	}
	return out
}

// Namespaces returns the namespaces the app deploys into (sorted, unique).
func (a *Application) Namespaces() []string {
	set := map[string]bool{}
	if a.Spec.Destination.Namespace != "" {
		set[a.Spec.Destination.Namespace] = true
	}
	for _, r := range a.Status.Resources {
		if r.Namespace != "" {
			set[r.Namespace] = true
		}
	}
	out := make([]string, 0, len(set))
	for ns := range set {
		out = append(out, ns)
	}
	sort.Strings(out)
	return out
}
