package reports

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/kazmkorkmaz/argocd-extension-kyverno/backend/internal/kube"
)

// fakeAPI serves lists from `objects` and hands out watch streams the test
// writes events into. Only wgpolicyk8s.io namespaced reports exist.
type fakeAPI struct {
	mu      sync.Mutex
	objects map[string]string // name -> report JSON (namespace "ns")
	lists   int
	watches chan *io.PipeWriter
}

const nsPath = "/apis/wgpolicyk8s.io/v1alpha2/policyreports"

func report(name, policy, result string) string {
	return fmt.Sprintf(`{"metadata": {"name": %q, "namespace": "ns", "resourceVersion": "%d"},
	  "scope": {"apiVersion": "apps/v1", "kind": "Deployment", "namespace": "ns", "name": %q},
	  "results": [{"policy": %q, "result": %q}]}`, name, time.Now().UnixNano(), name, policy, result)
}

func (f *fakeAPI) Get(_ context.Context, path string, out any) error {
	if !strings.HasPrefix(path, nsPath+"?") {
		return kube.ErrNotFound
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.lists++
	items := []string{}
	for _, o := range f.objects {
		items = append(items, o)
	}
	return json.Unmarshal([]byte(`{"metadata": {"resourceVersion": "1"}, "items": [`+strings.Join(items, ",")+`]}`), out)
}

func (f *fakeAPI) Watch(_ context.Context, path string) (io.ReadCloser, error) {
	if !strings.HasPrefix(path, nsPath+"?") {
		return nil, kube.ErrNotFound
	}
	r, w := io.Pipe()
	f.watches <- w
	return r, nil
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestCache(t *testing.T) {
	retryInterval = 10 * time.Millisecond
	f := &fakeAPI{objects: map[string]string{"a": report("a", "p1", "fail")}, watches: make(chan *io.PipeWriter, 4)}
	c := NewCache(f, slog.New(slog.NewTextHandler(io.Discard, nil)))
	defer c.Stop()
	waitFor(t, "sync", c.Synced)

	results := func() map[string]string {
		res, err := c.Collect(context.Background(), []string{"ns"}, false, nil)
		if err != nil {
			t.Fatal(err)
		}

		m := map[string]string{}
		for _, r := range res {
			m[r.Resource.Name] = r.Policy + "=" + r.Result
		}
		return m
	}
	if got := results(); got["a"] != "p1=fail" || len(got) != 1 {
		t.Fatalf("after list: %v", got)
	}
	if other, _ := c.Collect(context.Background(), []string{"other"}, false, nil); len(other) != 0 {
		t.Fatalf("namespace filter ignored: %v", other)
	}

	w := <-f.watches
	send := func(typ, obj string) {
		if _, err := fmt.Fprintf(w, `{"type": %q, "object": %s}`+"\n", typ, obj); err != nil {
			t.Fatal(err)
		}
	}
	send("ADDED", report("b", "p2", "pass"))
	send("MODIFIED", report("a", "p1", "pass"))
	waitFor(t, "watch events", func() bool { g := results(); return g["a"] == "p1=pass" && g["b"] == "p2=pass" })
	send("DELETED", report("b", "p2", "pass"))
	waitFor(t, "delete", func() bool { _, ok := results()["b"]; return !ok })

	// 410 Gone: the cache re-lists and picks up what changed meanwhile.
	f.mu.Lock()
	f.objects["c"] = report("c", "p3", "fail")
	listsBefore := f.lists
	f.mu.Unlock()
	send("ERROR", `{"kind": "Status", "code": 410}`)
	waitFor(t, "re-list", func() bool { _, ok := results()["c"]; return ok })
	f.mu.Lock()
	if f.lists <= listsBefore {
		t.Fatal("410 did not trigger a re-list")
	}
	f.mu.Unlock()
}

type goneAPI struct {
	lists  int
	cancel context.CancelFunc
}

func (f *goneAPI) Get(_ context.Context, _ string, out any) error {
	f.lists++
	if f.lists == 2 {
		f.cancel()
	}
	return json.Unmarshal([]byte(`{"metadata":{"resourceVersion":"1"},"items":[]}`), out)
}

func (f *goneAPI) Watch(_ context.Context, _ string) (io.ReadCloser, error) {
	return failingCloseStream{strings.NewReader(`{"type":"ERROR","object":{"code":410}}`)}, nil
}

type failingCloseStream struct{ io.Reader }

func (failingCloseStream) Close() error { return errors.New("close failed") }

func TestCacheLogsCloseErrorBeforeRelist(t *testing.T) {
	oldRetry := retryInterval
	retryInterval = time.Minute
	defer func() { retryInterval = oldRetry }()

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	api := &goneAPI{cancel: cancel}
	var logs bytes.Buffer
	c := &Cache{g: api, log: slog.New(slog.NewTextHandler(&logs, nil))}
	c.run(ctx, &store{path: nsPath}, api)

	if api.lists != 2 {
		t.Fatal("410 did not trigger an immediate re-list")
	}
	if !strings.Contains(logs.String(), "watch reports") || !strings.Contains(logs.String(), "close watch stream: close failed") {
		t.Fatalf("close error was not logged: %s", logs.String())
	}
}
