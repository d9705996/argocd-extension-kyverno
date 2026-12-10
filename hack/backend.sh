#!/usr/bin/env bash
# Build the backend image inside minikube and (re)deploy it.
source "$(dirname "$0")/common.sh"

log "Building backend image inside minikube (runs go vet + tests)"
minikube -p "$PROFILE" image build -t kyverno-argocd-backend:dev "$ROOT/backend"

log "Deploying backend"
k apply -f "$ROOT/deploy/backend.yaml"
# deploy/backend.yaml points at the released image; use the local build.
k -n "$NS" set image deploy/kyverno-argocd-backend backend=kyverno-argocd-backend:dev
# Local setup reads remote clusters too (the demo "edge-demo" cluster).
k apply -f "$ROOT/deploy/remote-clusters.yaml"
k -n "$NS" set env deploy/kyverno-argocd-backend REMOTE_CLUSTERS=true
k -n "$NS" rollout restart deploy/kyverno-argocd-backend
k -n "$NS" rollout status deploy/kyverno-argocd-backend --timeout=120s
