package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/kazmkorkmaz/argocd-extension-kyverno/backend/internal/clusters"
	"github.com/kazmkorkmaz/argocd-extension-kyverno/backend/internal/evaluate"
	"github.com/kazmkorkmaz/argocd-extension-kyverno/backend/internal/kube"
	"github.com/kazmkorkmaz/argocd-extension-kyverno/backend/internal/server"
)

func main() {
	log := slog.New(slog.NewJSONHandler(os.Stdout, nil))

	kc, err := kube.New()
	if err != nil {
		log.Error("kubernetes client", "err", err)
		os.Exit(1)
	}

	urls := os.Getenv("ALLOWED_CLUSTER_URLS")
	if urls == "" {
		urls = server.InClusterURL
	}
	addr := os.Getenv("LISTEN_ADDR")
	if addr == "" {
		addr = ":8080"
	}

	names := os.Getenv("ALLOWED_CLUSTER_NAMES")
	if names == "" {
		names = server.InClusterName
	}
	s := &server.Server{Kube: kc, ClusterURLs: server.ParseList(urls), ClusterNames: server.ParseList(names), Log: log}

	remote := os.Getenv("REMOTE_CLUSTERS") == "true"
	clusterConfigNS := os.Getenv("CLUSTER_CONFIGMAP_NAMESPACE")
	argoNS := os.Getenv("ARGOCD_NAMESPACE")
	if argoNS == "" {
		argoNS = "argocd"
	}
	// Credential plugins remote clusters may use (execProviderConfig,
	// awsAuthConfig), by file name.
	if v := os.Getenv("ALLOWED_EXEC_COMMANDS"); v != "" {
		kube.AllowedExecCommands = server.ParseList(v)
	}
	s.Clusters = &clusters.Registry{
		Local: kc, LocalURLs: s.ClusterURLs, LocalNames: s.ClusterNames, LocalName: s.LocalClusterName(),
		Remote: remote, Namespace: argoNS, ConfigMapNamespace: clusterConfigNS,
		ConfigMapSelector: os.Getenv("CLUSTER_CONFIGMAP_LABEL_SELECTOR"),
	}
	log.Info("clusters", "remote", remote, "argocdNamespace", argoNS, "clusterConfigMapNamespace", clusterConfigNS)

	// Pre-sync check: the Kyverno CLI, shipped in the backend image.
	cli := os.Getenv("KYVERNO_CLI")
	if cli == "" {
		cli = "/usr/local/bin/kyverno"
	}
	s.Eval = evaluate.NewRunner(cli, 2, 20*time.Second)
	log.Info("pre-sync check", "cli", cli, "available", s.Eval.Available())

	// Report cache (list + watch per cluster); CACHE_REPORTS=false lists on
	// every request instead.
	s.CacheReports = os.Getenv("CACHE_REPORTS") != "false"
	srv := &http.Server{
		Addr:              addr,
		Handler:           logRequests(log, s.Handler()),
		ReadHeaderTimeout: 5 * time.Second,
		WriteTimeout:      30 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdown)
	}()

	log.Info("listening", "addr", addr)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Error("server", "err", err)
		os.Exit(1)
	}
}

func logRequests(log *slog.Logger, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		next.ServeHTTP(w, r)
		if r.URL.Path != "/healthz" {
			log.Info("request", "method", r.Method, "path", r.URL.Path, "query", r.URL.RawQuery,
				"app", r.Header.Get("Argocd-Application-Name"), "user", r.Header.Get("Argocd-Username"),
				"duration", time.Since(start).String())
		}
	})
}
