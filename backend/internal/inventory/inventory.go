// Package inventory lists the Kyverno policies and policy exceptions in the
// cluster the backend runs in, summarized for display (read only).
package inventory

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"

	"github.com/kazmkorkmaz/argocd-extension-kyverno/backend/internal/kube"
	"github.com/kazmkorkmaz/argocd-extension-kyverno/backend/internal/reports"
)

type Rule struct {
	Name       string `json:"name,omitempty"`
	Expression string `json:"expression,omitempty"`
	Message    string `json:"message,omitempty"`
}

type Policy struct {
	APIVersion  string `json:"apiVersion"`
	Kind        string `json:"kind"`
	Name        string `json:"name"`
	Namespace   string `json:"namespace,omitempty"`
	Legacy      bool   `json:"legacy,omitempty"` // kyverno.io types, not executed by Kyverno >= 1.20
	Title       string `json:"title,omitempty"`
	Description string `json:"description,omitempty"`
	Category    string `json:"category,omitempty"`
	Severity    string `json:"severity,omitempty"`
	// How to fix a violation, from this extension's annotations
	// policies.kyverno.io/remediation (text, may hold YAML) and
	// policies.kyverno.io/remediation-url (link to docs or a runbook).
	Remediation    string         `json:"remediation,omitempty"`
	RemediationURL string         `json:"remediationUrl,omitempty"`
	Actions        []string       `json:"actions"`   // Deny / Audit / Warn, or Mutate / Generate / Delete
	Resources      []string       `json:"resources"` // matched resources, e.g. "pods", "apps/deployments"
	Autogen        []string       `json:"autogen,omitempty"`
	Operations     []string       `json:"operations,omitempty"`
	Background     *bool          `json:"background,omitempty"`
	Ready          *bool          `json:"ready,omitempty"`
	Status         string         `json:"status,omitempty"`
	Rules          []Rule         `json:"rules"`
	Created        string         `json:"created,omitempty"`
	Spec           map[string]any `json:"spec"`
}

type PolicyRef struct {
	Name  string   `json:"name"`
	Kind  string   `json:"kind,omitempty"`
	Rules []string `json:"rules,omitempty"`
}

type Exception struct {
	APIVersion   string            `json:"apiVersion"`
	Name         string            `json:"name"`
	Namespace    string            `json:"namespace"`
	Legacy       bool              `json:"legacy,omitempty"`
	Policies     []PolicyRef       `json:"policies"`
	Conditions   []Rule            `json:"conditions"`
	Images       []string          `json:"images,omitempty"`
	ExpiresAt    string            `json:"expiresAt,omitempty"`
	ReportResult string            `json:"reportResult,omitempty"`
	Properties   map[string]string `json:"properties,omitempty"`
	Created      string            `json:"created,omitempty"`
	Spec         map[string]any    `json:"spec"`
}

type Inventory struct {
	Policies   []Policy    `json:"policies"`
	Exceptions []Exception `json:"exceptions"`
}

type source struct {
	path, apiVersion, kind string
	legacy                 bool
}

var policySources = []source{
	{"/apis/policies.kyverno.io/v1/validatingpolicies", "policies.kyverno.io/v1", "ValidatingPolicy", false},
	{"/apis/policies.kyverno.io/v1/namespacedvalidatingpolicies", "policies.kyverno.io/v1", "NamespacedValidatingPolicy", false},
	{"/apis/policies.kyverno.io/v1/imagevalidatingpolicies", "policies.kyverno.io/v1", "ImageValidatingPolicy", false},
	{"/apis/policies.kyverno.io/v1/namespacedimagevalidatingpolicies", "policies.kyverno.io/v1", "NamespacedImageValidatingPolicy", false},
	{"/apis/policies.kyverno.io/v1/mutatingpolicies", "policies.kyverno.io/v1", "MutatingPolicy", false},
	{"/apis/policies.kyverno.io/v1/namespacedmutatingpolicies", "policies.kyverno.io/v1", "NamespacedMutatingPolicy", false},
	{"/apis/policies.kyverno.io/v1/generatingpolicies", "policies.kyverno.io/v1", "GeneratingPolicy", false},
	{"/apis/policies.kyverno.io/v1/namespacedgeneratingpolicies", "policies.kyverno.io/v1", "NamespacedGeneratingPolicy", false},
	{"/apis/policies.kyverno.io/v1/deletingpolicies", "policies.kyverno.io/v1", "DeletingPolicy", false},
	{"/apis/policies.kyverno.io/v1/namespaceddeletingpolicies", "policies.kyverno.io/v1", "NamespacedDeletingPolicy", false},
	{"/apis/kyverno.io/v1/clusterpolicies", "kyverno.io/v1", "ClusterPolicy", true},
	{"/apis/kyverno.io/v1/policies", "kyverno.io/v1", "Policy", true},
}

var exceptionSources = []source{
	{"/apis/policies.kyverno.io/v1/policyexceptions", "policies.kyverno.io/v1", "PolicyException", false},
	{"/apis/kyverno.io/v2/policyexceptions", "kyverno.io/v2", "PolicyException", true},
}

type object = map[string]any

func list(ctx context.Context, g reports.Getter, path string) ([]object, error) {
	var l struct {
		Items []object `json:"items"`
	}
	if err := g.Get(ctx, path, &l); err != nil {
		if errors.Is(err, kube.ErrNotFound) {
			return nil, nil // API not installed in this Kyverno version
		}
		return nil, fmt.Errorf("list %s: %w", path, err)
	}
	return l.Items, nil
}

func Load(ctx context.Context, g reports.Getter) (*Inventory, error) {
	inv := &Inventory{Policies: []Policy{}, Exceptions: []Exception{}}
	for _, s := range policySources {
		items, err := list(ctx, g, s.path)
		if err != nil {
			return nil, err
		}
		for _, o := range items {
			inv.Policies = append(inv.Policies, toPolicy(o, s))
		}
	}
	for _, s := range exceptionSources {
		items, err := list(ctx, g, s.path)
		if err != nil {
			return nil, err
		}
		for _, o := range items {
			inv.Exceptions = append(inv.Exceptions, toException(o, s))
		}
	}
	sort.Slice(inv.Policies, func(i, j int) bool {
		a, b := inv.Policies[i], inv.Policies[j]
		if ka, kb := a.Name+"/"+a.Namespace, b.Name+"/"+b.Namespace; ka != kb {
			return ka < kb
		}
		return a.APIVersion+"/"+a.Kind < b.APIVersion+"/"+b.Kind
	})
	sort.Slice(inv.Exceptions, func(i, j int) bool {
		return inv.Exceptions[i].Namespace+"/"+inv.Exceptions[i].Name < inv.Exceptions[j].Namespace+"/"+inv.Exceptions[j].Name
	})
	return inv, nil
}

func toPolicy(o object, s source) Policy {
	md := m(o, "metadata")
	ann := m(md, "annotations")
	spec := m(o, "spec")
	p := Policy{
		APIVersion:     s.apiVersion,
		Kind:           s.kind,
		Name:           str(md, "name"),
		Namespace:      str(md, "namespace"),
		Legacy:         s.legacy,
		Title:          str(ann, "policies.kyverno.io/title"),
		Description:    strings.TrimSpace(str(ann, "policies.kyverno.io/description")),
		Category:       str(ann, "policies.kyverno.io/category"),
		Severity:       str(ann, "policies.kyverno.io/severity"),
		Remediation:    strings.TrimSpace(str(ann, "policies.kyverno.io/remediation")),
		RemediationURL: safeURL(str(ann, "policies.kyverno.io/remediation-url")),
		Created:        str(md, "creationTimestamp"),
		Spec:           spec,
		Actions:        []string{},
		Resources:      []string{},
		Rules:          []Rule{},
	}
	if s.legacy {
		legacyPolicy(&p, spec)
	} else {
		celPolicy(&p, spec, s.kind)
	}

	// Ready state: CEL types use status.conditionStatus, legacy ones status.conditions.
	st := m(o, "status")
	if cs := m(st, "conditionStatus"); cs != nil {
		if r, ok := cs["ready"].(bool); ok {
			p.Ready = &r
		}
		p.Status = str(cs, "message")
	} else if conds, ok := st["conditions"].([]any); ok {
		for _, c := range conds {
			if cm, _ := c.(object); str(cm, "type") == "Ready" {
				r := str(cm, "status") == "True"
				p.Ready = &r
				p.Status = str(cm, "message")
			}
		}
	}
	for _, c := range mapValues(m(m(st, "autogen"), "configs")) {
		for _, t := range slice(m(c.(object), ""), "targets") {
			p.Autogen = appendUnique(p.Autogen, str(t, "kind"))
		}
	}
	sort.Strings(p.Autogen)
	return p
}

func celPolicy(p *Policy, spec object, kind string) {
	switch {
	case strings.Contains(kind, "Mutating"):
		p.Actions = []string{"Mutate"}
	case strings.Contains(kind, "Generating"):
		p.Actions = []string{"Generate"}
	case strings.Contains(kind, "Deleting"):
		p.Actions = []string{"Delete"}
	default:
		p.Actions = strs(spec, "validationActions")
		if len(p.Actions) == 0 {
			p.Actions = []string{"Deny"} // Kubernetes ValidatingAdmissionPolicy-style default
		}
	}
	for _, rr := range slice(m(spec, "matchConstraints"), "resourceRules") {
		groups := strs(rr, "apiGroups")
		for _, res := range strs(rr, "resources") {
			p.Resources = appendUnique(p.Resources, qualify(groups, res))
		}
		for _, op := range strs(rr, "operations") {
			p.Operations = appendUnique(p.Operations, op)
		}
	}
	if eval := m(spec, "evaluation"); eval != nil {
		if bg := m(eval, "background"); bg != nil {
			if b, ok := bg["enabled"].(bool); ok {
				p.Background = &b
			}
		}
	}
	for i, v := range slice(spec, "validations") {
		msg := str(v, "message")
		if msg == "" {
			msg = str(v, "messageExpression")
		}
		p.Rules = append(p.Rules, Rule{Name: fmt.Sprintf("validation %d", i+1), Expression: str(v, "expression"), Message: msg})
	}
	for i, v := range slice(spec, "mutations") {
		expr := str(m(v, "applyConfiguration"), "expression")
		if expr == "" {
			expr = str(m(v, "jsonPatch"), "expression")
		}
		p.Rules = append(p.Rules, Rule{Name: fmt.Sprintf("mutation %d", i+1), Expression: expr})
	}
	for i, v := range slice(spec, "generate") {
		p.Rules = append(p.Rules, Rule{Name: fmt.Sprintf("generate %d", i+1), Expression: str(v, "expression")})
	}
	for _, v := range slice(spec, "conditions") { // deleting policies
		p.Rules = append(p.Rules, Rule{Name: str(v, "name"), Expression: str(v, "expression")})
	}
}

func legacyPolicy(p *Policy, spec object) {
	if a := str(spec, "validationFailureAction"); a != "" {
		p.Actions = appendUnique(p.Actions, normalizeAction(a))
	}
	if b, ok := spec["background"].(bool); ok {
		p.Background = &b
	}
	for _, r := range slice(spec, "rules") {
		rule := Rule{Name: str(r, "name")}
		switch {
		case m(r, "validate") != nil:
			v := m(r, "validate")
			rule.Message = str(v, "message")
			if a := str(v, "failureAction"); a != "" {
				p.Actions = appendUnique(p.Actions, normalizeAction(a))
			}
		case m(r, "mutate") != nil:
			p.Actions = appendUnique(p.Actions, "Mutate")
		case m(r, "generate") != nil:
			p.Actions = appendUnique(p.Actions, "Generate")
		case m(r, "verifyImages") != nil || r["verifyImages"] != nil:
			p.Actions = appendUnique(p.Actions, "VerifyImages")
		}
		match := m(r, "match")
		for _, key := range []string{"any", "all"} {
			for _, f := range slice(match, key) {
				for _, k := range strs(m(f, "resources"), "kinds") {
					p.Resources = appendUnique(p.Resources, k)
				}
			}
		}
		for _, k := range strs(m(match, "resources"), "kinds") {
			p.Resources = appendUnique(p.Resources, k)
		}
		p.Rules = append(p.Rules, rule)
	}
	if len(p.Actions) == 0 {
		p.Actions = []string{"Audit"} // legacy default
	}
}

func toException(o object, s source) Exception {
	md := m(o, "metadata")
	spec := m(o, "spec")
	e := Exception{
		APIVersion:   s.apiVersion,
		Name:         str(md, "name"),
		Namespace:    str(md, "namespace"),
		Legacy:       s.legacy,
		ExpiresAt:    str(spec, "expiresAt"),
		ReportResult: str(spec, "reportResult"),
		Images:       strs(spec, "images"),
		Created:      str(md, "creationTimestamp"),
		Spec:         spec,
		Policies:     []PolicyRef{},
		Conditions:   []Rule{},
	}
	if props := m(spec, "properties"); props != nil {
		e.Properties = map[string]string{}
		for k, v := range props {
			e.Properties[k] = fmt.Sprint(v)
		}
	}
	if s.legacy {
		for _, x := range slice(spec, "exceptions") {
			e.Policies = append(e.Policies, PolicyRef{Name: str(x, "policyName"), Rules: strs(x, "ruleNames")})
		}
	} else {
		if e.ReportResult == "" {
			e.ReportResult = "skip"
		}
		for _, r := range slice(spec, "policyRefs") {
			e.Policies = append(e.Policies, PolicyRef{Name: str(r, "name"), Kind: str(r, "kind")})
		}
		for _, c := range slice(spec, "matchConditions") {
			e.Conditions = append(e.Conditions, Rule{Name: str(c, "name"), Expression: str(c, "expression")})
		}
	}
	return e
}

// --- helpers for untyped JSON ---

func m(o object, key string) object {
	if o == nil {
		return nil
	}
	if key == "" {
		return o
	}
	v, _ := o[key].(map[string]any)
	return v
}

func str(o object, key string) string {
	if o == nil {
		return ""
	}
	s, _ := o[key].(string)
	return s
}

func strs(o object, key string) []string {
	var out []string
	if o == nil {
		return out
	}
	for _, v := range sliceAny(o[key]) {
		if s, ok := v.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

func slice(o object, key string) []object {
	var out []object
	if o == nil {
		return out
	}
	for _, v := range sliceAny(o[key]) {
		if mm, ok := v.(map[string]any); ok {
			out = append(out, mm)
		}
	}
	return out
}

func sliceAny(v any) []any {
	s, _ := v.([]any)
	return s
}

func mapValues(o object) []any {
	out := make([]any, 0, len(o))
	keys := make([]string, 0, len(o))
	for k := range o {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		if _, ok := o[k].(map[string]any); ok {
			out = append(out, o[k])
		}
	}
	return out
}

func appendUnique(list []string, v string) []string {
	if v == "" {
		return list
	}
	for _, x := range list {
		if x == v {
			return list
		}
	}
	return append(list, v)
}

// qualify prefixes a resource with its API group(s), e.g. "apps/deployments".
func qualify(groups []string, res string) string {
	var named []string
	for _, g := range groups {
		if g != "" {
			named = append(named, g)
		}
	}
	if len(named) == 0 {
		return res
	}
	return strings.Join(named, ",") + "/" + res
}

func normalizeAction(a string) string {
	switch strings.ToLower(a) {
	case "enforce":
		return "Deny"
	case "audit":
		return "Audit"
	}
	return a
}

// safeURL keeps only http(s) links, so an annotation can't inject a
// javascript: URL into the UI.
func safeURL(v string) string {
	v = strings.TrimSpace(v)
	if strings.HasPrefix(v, "https://") || strings.HasPrefix(v, "http://") {
		return v
	}
	return ""
}
