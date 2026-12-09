#!/usr/bin/env bash
# LOCAL DEMO ONLY: registers the same minikube cluster in Argo CD a second time,
# as "edge-demo" through the node IP, so the UI has a second ("remote") cluster
# for the cluster filter. Uses a cluster-admin service account token: never do
# this against a real cluster.
source "$(dirname "$0")/common.sh"

IP="$(minikube -p "$PROFILE" ip)"
SERVER="https://$IP:8443"

log "Service account for Argo CD in kube-system"
k -n kube-system create serviceaccount argocd-manager --dry-run=client -o yaml | k apply -f -
k create clusterrolebinding argocd-manager --clusterrole=cluster-admin --serviceaccount=kube-system:argocd-manager \
  --dry-run=client -o yaml | k apply -f -
k apply -f - <<EOF
apiVersion: v1
kind: Secret
metadata:
  name: argocd-manager-token
  namespace: kube-system
  annotations:
    kubernetes.io/service-account.name: argocd-manager
type: kubernetes.io/service-account-token
EOF
for _ in $(seq 1 20); do
  TOKEN="$(k -n kube-system get secret argocd-manager-token -o jsonpath='{.data.token}' | base64 -d)"
  [ -n "$TOKEN" ] && break
  sleep 1
done
CA="$(k -n kube-system get secret argocd-manager-token -o jsonpath='{.data.ca\.crt}')"

log "Registering cluster edge-demo ($SERVER)"
k apply -f - <<EOF
apiVersion: v1
kind: Secret
metadata:
  name: cluster-edge-demo
  namespace: $NS
  labels:
    argocd.argoproj.io/secret-type: cluster
type: Opaque
stringData:
  name: edge-demo
  server: $SERVER
  config: |
    {"bearerToken": "$TOKEN", "tlsClientConfig": {"caData": "$CA"}}
EOF

log "Demo application on edge-demo"
k apply -f - <<EOF
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: helm-guestbook-edge
  namespace: $NS
spec:
  project: default
  source:
    repoURL: https://github.com/argoproj/argocd-example-apps.git
    targetRevision: HEAD
    path: helm-guestbook
  destination:
    name: edge-demo
    namespace: edge-guestbook
  syncPolicy:
    automated: { prune: true, selfHeal: true }
    syncOptions: [CreateNamespace=true]
EOF
