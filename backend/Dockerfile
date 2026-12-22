# Kyverno CLI for the pre-sync check. Match it to the Kyverno version of your
# clusters (CEL policies.kyverno.io/v1 types need >= v1.20).
ARG KYVERNO_CLI_VERSION=v1.20.0
ARG ARGOCD_VERSION=v3.6.4
FROM ghcr.io/kyverno/kyverno-cli:${KYVERNO_CLI_VERSION} AS kyverno
FROM quay.io/argoproj/argocd:${ARGOCD_VERSION} AS argocd

FROM golang:1.25-alpine AS build
WORKDIR /src
COPY go.mod ./
RUN go mod download
COPY . .
# The evaluate tests also run the real CLI.
COPY --from=kyverno /ko-app/kubectl-kyverno /usr/local/bin/kyverno
RUN go vet ./... && KYVERNO_CLI_TEST=/usr/local/bin/kyverno go test ./... && \
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/kyverno-argocd-backend .

FROM gcr.io/distroless/static:nonroot
COPY --from=build /out/kyverno-argocd-backend /kyverno-argocd-backend
COPY --from=kyverno /ko-app/kubectl-kyverno /usr/local/bin/kyverno
COPY --from=argocd /usr/local/bin/argocd /usr/local/bin/argocd-k8s-auth
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/kyverno-argocd-backend"]
