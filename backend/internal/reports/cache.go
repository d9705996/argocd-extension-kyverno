package reports

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/url"
	"sync"
	"sync/atomic"
	"time"

	"github.com/kazmkorkmaz/argocd-extension-kyverno/backend/internal/kube"
)

// Watcher opens Kubernetes watch streams (kube.Client implements it).
type Watcher interface {
	Watch(ctx context.Context, path string) (io.ReadCloser, error)
}

// Cache keeps every policy report of one cluster in memory, with one list and
// one watch per report type, so a request costs no API call: N applications
// no longer mean N × namespaces list calls against the cluster. Until the
// first list has completed, Collect falls back to listing.
type Cache struct {
	g        Getter
	stores   []*store
	cancel   context.CancelFunc
	lastUsed atomic.Int64 // unix seconds
	log      *slog.Logger
}

type store struct {
	path    string // cluster-wide list path
	cluster bool   // cluster-scoped report kind

	mu     sync.RWMutex
	synced bool
	absent bool // API not installed
	items  map[string]rawReport
}

// Tunables, replaceable in tests.
var (
	listPage      = 500
	watchTimeout  = 5 * time.Minute
	retryInterval = 5 * time.Second
	absentRecheck = 5 * time.Minute
)

// NewCache starts caching the reports of the cluster g talks to. It returns
// nil if g can't watch; callers then list directly.
func NewCache(g Getter, log *slog.Logger) *Cache {
	w, ok := g.(Watcher)
	if !ok {
		return nil
	}
	ctx, cancel := context.WithCancel(context.Background())
	c := &Cache{g: g, cancel: cancel, log: log}
	for _, a := range apis {
		base := "/apis/" + a.group + "/" + a.version + "/"
		c.stores = append(c.stores, &store{path: base + a.namespaced}, &store{path: base + a.cluster, cluster: true})
	}
	c.touch()
	for _, s := range c.stores {
		go c.run(ctx, s, w)
	}
	return c
}

// Stop ends the watches.
func (c *Cache) Stop() { c.cancel() }

// Synced reports whether every report type has been listed once.
func (c *Cache) Synced() bool {
	for _, s := range c.stores {
		s.mu.RLock()
		ok := s.synced
		s.mu.RUnlock()
		if !ok {
			return false
		}
	}
	return true
}

// IdleSince returns when the cache was last used.
func (c *Cache) IdleSince() time.Time { return time.Unix(c.lastUsed.Load(), 0) }

func (c *Cache) touch() { c.lastUsed.Store(time.Now().Unix()) }

// Collect is Collect served from memory.
func (c *Cache) Collect(ctx context.Context, namespaces []string, includeCluster bool, keep func(ResourceRef) bool) ([]Result, error) {
	c.touch()
	if !c.Synced() {
		return Collect(ctx, c.g, namespaces, includeCluster, keep)
	}
	inNS := map[string]bool{}
	for _, ns := range namespaces {
		inNS[ns] = true
	}
	col := newCollector(keep)
	for _, s := range c.stores {
		if s.cluster && !includeCluster {
			continue
		}
		s.mu.RLock()
		for _, rep := range s.items {
			if s.cluster || inNS[rep.Metadata.Namespace] {
				col.add(rep)
			}
		}
		s.mu.RUnlock()
	}
	return col.results(), nil
}

func (c *Cache) run(ctx context.Context, s *store, w Watcher) {
	for ctx.Err() == nil {
		rv, err := c.list(ctx, s)
		switch {
		case errors.Is(err, kube.ErrNotFound):
			s.mu.Lock()
			s.absent, s.synced, s.items = true, true, map[string]rawReport{}
			s.mu.Unlock()
			sleep(ctx, absentRecheck)
			continue
		case err != nil:
			if ctx.Err() == nil {
				c.log.Warn("list reports for cache", "path", s.path, "err", err)
			}
			sleep(ctx, retryInterval)
			continue
		}
		// Watch from the listed version until the server says it is too old.
		for ctx.Err() == nil {
			started := time.Now()
			next, gone, err := c.watch(ctx, s, w, rv)
			if next != "" {
				rv = next
			}
			if err != nil && ctx.Err() == nil {
				c.log.Warn("watch reports", "path", s.path, "err", err)
			}
			if gone {
				break
			}
			if err != nil && ctx.Err() == nil {
				sleep(ctx, retryInterval)
			} else if time.Since(started) < time.Second {
				sleep(ctx, retryInterval) // stream closed at once: don't spin
			}
		}
	}
}

func (c *Cache) list(ctx context.Context, s *store) (string, error) {
	items := map[string]rawReport{}
	cont, rv := "", ""
	for {
		q := url.Values{"limit": {fmt.Sprint(listPage)}}
		if cont != "" {
			q.Set("continue", cont)
		}
		var page struct {
			Metadata struct {
				ResourceVersion string `json:"resourceVersion"`
				Continue        string `json:"continue"`
			} `json:"metadata"`
			Items []rawReport `json:"items"`
		}
		if err := c.g.Get(ctx, s.path+"?"+q.Encode(), &page); err != nil {
			return "", err
		}
		for _, r := range page.Items {
			items[r.Metadata.Namespace+"/"+r.Metadata.Name] = r
		}
		rv, cont = page.Metadata.ResourceVersion, page.Metadata.Continue
		if cont == "" {
			break
		}
	}
	s.mu.Lock()
	s.items, s.synced, s.absent = items, true, false
	s.mu.Unlock()
	return rv, nil
}

type event struct {
	Type   string          `json:"type"`
	Object json.RawMessage `json:"object"`
}

// watch applies events until the stream ends. It returns the last resource
// version seen, and gone=true when a re-list is needed (410 / expired).
func (c *Cache) watch(ctx context.Context, s *store, w Watcher, rv string) (_ string, _ bool, resultErr error) {
	q := url.Values{"watch": {"1"}, "allowWatchBookmarks": {"true"}, "timeoutSeconds": {fmt.Sprint(int(watchTimeout.Seconds()))}, "resourceVersion": {rv}}
	body, err := w.Watch(ctx, s.path+"?"+q.Encode())
	if err != nil {
		return "", errors.Is(err, kube.ErrNotFound), err
	}
	defer func() {
		if err := body.Close(); err != nil {
			resultErr = errors.Join(resultErr, fmt.Errorf("close watch stream: %w", err))
		}
	}()
	dec := json.NewDecoder(body)
	last := ""
	for {
		var ev event
		if err := dec.Decode(&ev); err != nil {
			if errors.Is(err, io.EOF) || ctx.Err() != nil {
				return last, false, nil // timeoutSeconds reached: re-watch
			}
			return last, false, err
		}
		if ev.Type == "ERROR" {
			var st struct {
				Code int `json:"code"`
			}
			_ = json.Unmarshal(ev.Object, &st)
			if st.Code == 410 {
				return last, true, nil
			}
			return last, false, fmt.Errorf("watch error event: %s", ev.Object)
		}
		var rep rawReport
		if err := json.Unmarshal(ev.Object, &rep); err != nil {
			return last, false, err
		}
		last = rep.Metadata.ResourceVersion
		k := rep.Metadata.Namespace + "/" + rep.Metadata.Name
		s.mu.Lock()
		switch ev.Type {
		case "ADDED", "MODIFIED":
			s.items[k] = rep
		case "DELETED":
			delete(s.items, k)
		}
		s.mu.Unlock()
	}
}

func sleep(ctx context.Context, d time.Duration) {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
	case <-t.C:
	}
}
