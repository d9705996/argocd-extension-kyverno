package inventory

import (
	"context"
	"encoding/json"
	"reflect"
	"testing"

	"github.com/kazmkorkmaz/argocd-extension-kyverno/backend/internal/kube"
)

type fakeKube map[string]string

func (f fakeKube) Get(_ context.Context, path string, out any) error {
	body, ok := f[path]
	if !ok {
		return kube.ErrNotFound
	}
	return json.Unmarshal([]byte(body), out)
}

// Shapes taken from a Kyverno v1.20 cluster.
var cluster = fakeKube{
	"/apis/policies.kyverno.io/v1/validatingpolicies": `{"items": [{
	  "metadata": {"name": "require-run-as-nonroot", "creationTimestamp": "2026-12-08T20:17:20Z",
	    "annotations": {"policies.kyverno.io/severity": "high", "policies.kyverno.io/category": "Pod Security",
	      "policies.kyverno.io/title": "Require runAsNonRoot", "policies.kyverno.io/description": " Containers must run as non-root. "}},
	  "spec": {"validationActions": ["Audit"],
	    "matchConstraints": {"resourceRules": [{"apiGroups": [""], "apiVersions": ["v1"], "operations": ["CREATE", "UPDATE"], "resources": ["pods"]}]},
	    "validations": [{"expression": "object.spec.securityContext.runAsNonRoot == true", "message": "Pods must set runAsNonRoot."}]},
	  "status": {"conditionStatus": {"ready": true, "message": "ok"},
	    "autogen": {"configs": {"defaults": {"targets": [{"kind": "Deployment"}, {"kind": "StatefulSet"}]}, "cronjobs": {"targets": [{"kind": "CronJob"}]}}}}}]}`,
	"/apis/policies.kyverno.io/v1/mutatingpolicies": `{"items": [{"metadata": {"name": "add-labels"},
	  "spec": {"matchConstraints": {"resourceRules": [{"apiGroups": ["apps"], "resources": ["deployments"]}]},
	    "mutations": [{"patchType": "ApplyConfiguration", "applyConfiguration": {"expression": "Object{}"}}]}}]}`,
	"/apis/kyverno.io/v1/clusterpolicies": `{"items": [{"metadata": {"name": "legacy"},
	  "spec": {"validationFailureAction": "Enforce", "background": false,
	    "rules": [{"name": "check", "match": {"any": [{"resources": {"kinds": ["Pod"]}}]}, "validate": {"message": "nope"}}]},
	  "status": {"conditions": [{"type": "Ready", "status": "True", "message": "Ready"}]}}]}`,
	"/apis/policies.kyverno.io/v1/policyexceptions": `{"items": [{"metadata": {"name": "allow-root", "namespace": "kyverno"},
	  "spec": {"policyRefs": [{"name": "require-run-as-nonroot", "kind": "ValidatingPolicy"}],
	    "matchConditions": [{"name": "ns", "expression": "object.metadata.namespace == 'legacy'"}],
	    "expiresAt": "2027-01-01T00:00:00Z", "properties": {"reason": "vendor image", "ticket": "SEC-42"}}}]}`,
}

func TestLoad(t *testing.T) {
	inv, err := Load(context.Background(), cluster)
	if err != nil {
		t.Fatal(err)
	}
	if len(inv.Policies) != 3 || len(inv.Exceptions) != 1 {
		t.Fatalf("got %d policies, %d exceptions", len(inv.Policies), len(inv.Exceptions))
	}
	byName := map[string]Policy{}
	for _, p := range inv.Policies {
		byName[p.Name] = p
	}

	v := byName["require-run-as-nonroot"]
	if v.Kind != "ValidatingPolicy" || v.Severity != "high" || v.Title != "Require runAsNonRoot" || v.Description != "Containers must run as non-root." {
		t.Errorf("metadata: %+v", v)
	}
	if !reflect.DeepEqual(v.Actions, []string{"Audit"}) || !reflect.DeepEqual(v.Resources, []string{"pods"}) {
		t.Errorf("actions/resources: %v %v", v.Actions, v.Resources)
	}
	if !reflect.DeepEqual(v.Autogen, []string{"CronJob", "Deployment", "StatefulSet"}) {
		t.Errorf("autogen: %v", v.Autogen)
	}
	if v.Ready == nil || !*v.Ready || len(v.Rules) != 1 || v.Rules[0].Message != "Pods must set runAsNonRoot." {
		t.Errorf("ready/rules: %+v", v)
	}

	mp := byName["add-labels"]
	if !reflect.DeepEqual(mp.Actions, []string{"Mutate"}) || !reflect.DeepEqual(mp.Resources, []string{"apps/deployments"}) || mp.Rules[0].Expression != "Object{}" {
		t.Errorf("mutating: %+v", mp)
	}

	l := byName["legacy"]
	if !l.Legacy || !reflect.DeepEqual(l.Actions, []string{"Deny"}) || !reflect.DeepEqual(l.Resources, []string{"Pod"}) || l.Ready == nil || !*l.Ready {
		t.Errorf("legacy: %+v", l)
	}

	e := inv.Exceptions[0]
	if e.ReportResult != "skip" || e.Properties["ticket"] != "SEC-42" || e.Policies[0].Name != "require-run-as-nonroot" || e.Conditions[0].Name != "ns" {
		t.Errorf("exception: %+v", e)
	}
}

func TestLoadWithoutKyverno(t *testing.T) {
	inv, err := Load(context.Background(), fakeKube{})
	if err != nil || len(inv.Policies) != 0 || inv.Policies == nil {
		t.Fatalf("want empty, non-nil lists: %+v %v", inv, err)
	}
}

func TestRemediation(t *testing.T) {
	k := fakeKube{
		"/apis/policies.kyverno.io/v1/validatingpolicies": `{"items": [
		  {"metadata": {"name": "a", "annotations": {
		    "policies.kyverno.io/remediation": "  Set securityContext.runAsNonRoot: true\n",
		    "policies.kyverno.io/remediation-url": "https://example.com/runbook"}}, "spec": {}},
		  {"metadata": {"name": "b", "annotations": {"policies.kyverno.io/remediation-url": "javascript:alert(1)"}}, "spec": {}}]}`,
	}
	inv, err := Load(context.Background(), k)
	if err != nil {
		t.Fatal(err)
	}
	a, b := inv.Policies[0], inv.Policies[1]
	if a.Remediation != "Set securityContext.runAsNonRoot: true" || a.RemediationURL != "https://example.com/runbook" {
		t.Fatalf("remediation not read: %+v", a)
	}
	if b.RemediationURL != "" {
		t.Fatalf("non-http remediation URL must be dropped, got %q", b.RemediationURL)
	}
}
