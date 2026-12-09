#!/usr/bin/env bash
# Create the whole local environment: minikube + Kyverno + Argo CD + extension + demo app.
source "$(dirname "$0")/common.sh"

if ! minikube -p "$PROFILE" status >/dev/null 2>&1; then
  log "Starting minikube profile '$PROFILE' (current kubectl context is left unchanged)"
  minikube start -p "$PROFILE" --driver=docker --cpus=4 --memory=3500 --keep-context
fi

log "Installing Kyverno"
h upgrade --install kyverno kyverno --repo https://kyverno.github.io/kyverno/ \
  $(version_flag "$KYVERNO_CHART_VERSION") \
  -n kyverno --create-namespace -f "$ROOT/deploy/local/kyverno-values.yaml" --wait --timeout 10m

# The UI ConfigMap must exist before argocd-server starts (its init container reads it).
"$ROOT/hack/ui.sh"

log "Installing Argo CD"
h upgrade --install argocd argo-cd --repo https://argoproj.github.io/argo-helm \
  $(version_flag "$ARGOCD_CHART_VERSION") \
  -n "$NS" --create-namespace -f "$ROOT/deploy/local/argocd-values.yaml" --wait --timeout 10m

"$ROOT/hack/backend.sh"

log "Applying demo policies and application"
k apply -f "$ROOT/deploy/local/demo/policies.yaml"
k apply -f "$ROOT/deploy/local/demo/application.yaml"
k apply -f "$ROOT/deploy/local/demo/exception.yaml"

log "Done"
echo "Admin password: $(k -n "$NS" get secret argocd-initial-admin-secret -o jsonpath='{.data.password}' | base64 -d)"
echo "Open the UI:    bash hack/port-forward.sh   ->  http://localhost:8080 (user: admin)"
