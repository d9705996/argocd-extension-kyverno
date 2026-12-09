package evaluate

import (
	"context"
	"encoding/json"
	"os"
	"testing"
	"time"
)

func obj(t *testing.T, s string) Object {
	t.Helper()
	var o Object
	if err := json.Unmarshal([]byte(s), &o); err != nil {
		t.Fatal(err)
	}
	return o
}

// Runs the real Kyverno CLI when KYVERNO_CLI_TEST points at it (the image
// build sets it).
func TestRunWithKyvernoCLI(t *testing.T) {
	cli := os.Getenv("KYVERNO_CLI_TEST")
	if cli == "" {
		t.Skip("KYVERNO_CLI_TEST not set")
	}
	policy := clean(obj(t, `{"metadata": {"name": "no-latest", "annotations": {"policies.kyverno.io/severity": "high"}},
	  "spec": {"validationActions": ["Deny"],
	    "matchConstraints": {"resourceRules": [{"apiGroups": [""], "apiVersions": ["v1"], "operations": ["CREATE", "UPDATE"], "resources": ["pods"]}]},
	    "validations": [{"expression": "object.spec.containers.all(c, !c.image.endsWith(':latest'))", "message": "no latest"}]}}`),
		"policies.kyverno.io/v1", "ValidatingPolicy")
	exception := clean(obj(t, `{"metadata": {"name": "allow-legacy", "namespace": "demo"},
	  "spec": {"policyRefs": [{"name": "no-latest", "kind": "ValidatingPolicy"}],
	    "matchConditions": [{"name": "legacy", "expression": "object.metadata.name == 'legacy'"}]}}`),
		"policies.kyverno.io/v1", "PolicyException")
	deploy := func(name, image string) Object {
		return obj(t, `{"apiVersion": "apps/v1", "kind": "Deployment", "metadata": {"name": "`+name+`", "namespace": "demo"},
		  "spec": {"selector": {"matchLabels": {"a": "b"}}, "template": {"metadata": {"labels": {"a": "b"}},
		    "spec": {"containers": [{"name": "c", "image": "`+image+`"}]}}}}`)
	}

	r := NewRunner(cli, 1, 60*time.Second)
	res, err := r.Run(context.Background(), []Object{policy}, []Object{exception},
		[]Object{deploy("bad", "nginx:latest"), deploy("good", "nginx:1.27"), deploy("legacy", "nginx:latest")})
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for _, x := range res {
		got[x.Resource.Name] = x.Result
		if x.Resource.Kind != "Deployment" || x.Resource.Group != "apps" || x.Resource.Namespace != "demo" {
			t.Fatalf("resource ref not kept: %+v", x.Resource)
		}
	}
	if got["bad"] != "fail" || got["good"] != "pass" || got["legacy"] != "skip" {
		t.Fatalf("want bad=fail good=pass legacy=skip, got %v (%+v)", got, res)
	}
}

func TestActions(t *testing.T) {
	a := Actions([]Object{
		{"metadata": map[string]any{"name": "audit"}, "spec": map[string]any{"validationActions": []any{"Audit", "Warn"}}},
		{"metadata": map[string]any{"name": "default"}, "spec": map[string]any{}},
	})
	if len(a["audit"]) != 2 || a["default"][0] != "Deny" {
		t.Fatalf("unexpected actions %v", a)
	}
}
