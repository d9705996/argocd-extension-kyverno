<p align="center">
  <img src="docs/logo.svg" alt="argocd-extension-kyverno logo" width="120">
</p>

<h1 align="center">argocd-extension-kyverno</h1>

<p align="center">Kyverno policy results, policies, exceptions and a pre-sync policy check inside the Argo CD UI.</p>

> Community project, not affiliated with the Argo or Kyverno projects.

![Policy health](docs/screenshots/policy-health.png)

Shows Kyverno policy report results inside the Argo CD UI:

- **Status panel** item on every application: counts of fail / warn / pass. Click it to open a flyout with every result for the application.
- **"Kyverno" tab** on resources (Deployment, Pod, Service, …): the results for that resource.
- **"Policies" page** in the left navigation, across every application the user can see:
  - *Filters* for cluster, project, application, namespace, kind, severity and free text. They apply to every number on the page and are kept in the URL (`?kyv-cluster=...`), so a filtered view can be shared.
  - *Policy health:* compliance rate, failing and high-severity checks, top violated policies, compliance by namespace, plus sortable application and policy tables. Click a row to filter or drill down.
  - *Violations:* every fail, error and warn result, grouped by policy, application or namespace. Each resource links straight to it in Argo CD, with its Kyverno tab open.
  - *Policies:* every policy installed in the cluster, including those with no results yet: type, mode (Enforce / Audit / Warn), severity, matched kinds (including autogen), ready status, violations, exceptions and compliance.
  - *Enforce readiness:* for every Audit / Warn policy, what switching it to Enforce would reject: "Ready" (nothing fails it) or "N blockers · M apps". The "Ready to enforce" filter lists the policies you can switch safely; the policy panel lists the applications whose next sync would be rejected.
  - *Exceptions:* every `PolicyException` (read only): which policies it exempts, its conditions, reason / ticket / approver (from `spec.properties`), expiry, and the resources it actually exempts (from the reports' `skip` results).
  - *Policy details:* click a policy anywhere to open a side panel with its description, how to fix it, mode, scope, CEL rules, violations, exceptions and its YAML. The open policy is kept in the URL (`?kyv-policy=...`).
- **"Policies" application view** (shield icon in the view switcher): the same dashboard for one application, with namespace, kind and severity filters, plus:
  - *Pre-sync check:* evaluates the application's desired state (what the next sync would apply) against its cluster's policies before you sync. It says whether the sync would be **rejected** (an Enforce policy fails on an out-of-sync resource), which violations are **new**, and which already fail today.
- **How to fix:** next to every violation (resource tab, flyout, Violations, pre-sync check) when the policy documents a fix, see [Remediation hints](#remediation-hints).

| Violations, with how to fix | Policies and enforce readiness |
| --- | --- |
| ![Violations](docs/screenshots/violations.png) | ![Policies](docs/screenshots/policies.png) |
| **Pre-sync check** | **Exceptions** |
| ![Pre-sync check](docs/screenshots/pre-sync-check.png) | ![Exceptions](docs/screenshots/exceptions.png) |
| **Resource tab** | |
| ![Resource tab](docs/screenshots/resource-tab.png) | |

Argo CD always appends extension pages to the end of the navigation; the position can't be chosen.

The global page makes one proxy call per application (at most 6 at a time), so Argo CD's per-application RBAC still decides what each user sees.

```
browser ──► argocd-server ──(proxy extension, RBAC checked)──► kyverno-argocd-backend ──► Kubernetes API
            /extensions/kyverno/api/v1/reports                  reads Application + PolicyReports
```

Why a backend: Kyverno recommends excluding its reports from Argo CD's resource cache, so the UI can't see them through the resource tree. The backend reads the `Application` named in the `Argocd-Application-Name` header and returns the results for the resources Argo CD manages for it, from the cluster the application is deployed to.

### Remediation hints

Two annotations on a policy (a convention of this extension, not of Kyverno) show a fix next to each of its violations:

```yaml
metadata:
  annotations:
    policies.kyverno.io/remediation: |-
      Give every container CPU and memory requests and a memory limit:

      resources:
        requests: {cpu: 100m, memory: 128Mi}
        limits: {memory: 256Mi}
    policies.kyverno.io/remediation-url: https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/
```

The text is shown as is (copy button included); only `http(s)` URLs are accepted. The demo policies in `deploy/local/demo/policies.yaml` all have one.

### Pre-sync check

`POST /api/v1/evaluate` (the "Pre-sync check" tab in the application view):

1. The browser reads the application's desired manifests from Argo CD (`/api/v1/applications/{name}/manifests`), with the user's own rights.
2. The backend reads the `ValidatingPolicy`, `NamespacedValidatingPolicy` and `PolicyException` objects of the application's cluster and runs the **Kyverno CLI** on them, offline: no kubeconfig, no cluster access, temporary files only, 20 s timeout, at most 2 runs at a time. Manifests without a namespace get the one Argo CD would use. Secrets are never sent to the CLI.
3. Results are compared with the live reports (new or already failing) and with each resource's sync status (the sync only applies out-of-sync resources; Enforce only rejects those).

The CLI ships in the backend image (`ghcr.io/kyverno/kyverno-cli`, build arg `KYVERNO_CLI_VERSION`, default v1.20.0; match it to your Kyverno). Not evaluated: mutating policies (they run before validation at admission), namespace selectors, image verification and policies that call the API server or registries.

### Report cache

The backend keeps each cluster's policy reports in memory (one list and one watch per report type, started on first use, stopped after 30 minutes without requests), so a request costs no API call: about 10 ms through Argo CD's proxy in the local setup, independent of the number of namespaces. Until the first list completes, it falls back to listing. Disable with `CACHE_REPORTS=false`. Needs `watch` on the report types (in `deploy/backend.yaml`). Policies and exceptions are cached for 15 s.

The Policies page scans applications 12 at a time and redraws at most every 300 ms while scanning.

### Remote clusters

For remote clusters, prefer a dedicated ConfigMap namespace and a workload identity with read-only permissions on the target clusters. Set `REMOTE_CLUSTERS=true` and `CLUSTER_CONFIGMAP_NAMESPACE` to that namespace. Give the backend ServiceAccount only `list` on ConfigMaps there. Restrict who can write there: those objects select the remote endpoints and authentication configuration.

Each ConfigMap needs the label `argocd-extension.io/cluster: "true"` and the string keys `data.name` (the Argo CD cluster name), `data.server` (the HTTPS endpoint), and `data.config` (JSON containing public TLS information and, if needed, an `execProviderConfig`). Do not put credentials in the ConfigMaps. A missing ConfigMap or a failed lookup never falls back to Secret discovery.

To reuse existing non-secret ConfigMaps with another label, set `CLUSTER_CONFIGMAP_LABEL_SELECTOR` to their Kubernetes label selector. This filters discovery, not authorization: namespace RBAC still controls access.

For legacy installations only, if `CLUSTER_CONFIGMAP_NAMESPACE` is unset, remote discovery reads Argo CD cluster Secrets. The required `list` permission can expose **all** Secrets in the Argo CD namespace: Kubernetes RBAC does not enforce the application's label selector. To enable legacy Secret discovery:

```bash
kubectl -n argocd apply -f deploy/remote-clusters.yaml
kubectl -n argocd set env deploy/kyverno-argocd-backend REMOTE_CLUSTERS=true
```

- The cluster is taken from the Application's own `spec.destination` (server URL or name), never from a request header.
- Supported credentials: bearer token, basic auth, TLS client certificate (with `caData`, `insecure`, `serverName`, `proxyUrl`), and credential plugins:
  - `awsAuthConfig` (EKS): run as `argocd-k8s-auth aws --cluster-name ... [--role-arn ...]`, like Argo CD does.
  - `execProviderConfig` (GKE, AKS, kubelogin, ...): the plugin is run with the client-go exec protocol (`KUBERNETES_EXEC_INFO`, `ExecCredential`). Tokens are cached until shortly before they expire and renewed after a 401.
  - Only plugins named in `ALLOWED_EXEC_COMMANDS` run (default `argocd-k8s-auth,kubelogin,gke-gcloud-auth-plugin,aws-iam-authenticator,aws`). Release images built with the updated Dockerfile include `argocd-k8s-auth` (AWS, GCP, Azure). Set `ALLOWED_EXEC_COMMANDS=argocd-k8s-auth` when it is the only plugin needed. A missing or failing plugin shows as "cluster not readable: <reason>".
  - Give the backend its own workload identity and grant it only the remote report, policy and exception read permissions it needs. Do not reuse the Argo CD application controller's privileges.
- Policies and exceptions are read per cluster, through one visible application on each cluster. With several clusters in view, the Policies tab adds a Cluster column, exceptions carry a cluster tag, and the policy panel shows results by cluster.
- Without `REMOTE_CLUSTERS=true`, apps on other clusters return HTTP 501, as before.

The Policies and Exceptions tabs read `GET /api/v1/inventory`: every `policies.kyverno.io/v1` policy type and `PolicyException`, plus the legacy `kyverno.io` `ClusterPolicy`, `Policy` and `PolicyException` (v2). Title and description come from the `policies.kyverno.io/title` and `policies.kyverno.io/description` annotations. Kyverno ignores exceptions unless they are enabled (Helm: `features.policyExceptions.enabled=true`); the local setup enables them and adds one demo exception.

Supported report APIs: `wgpolicyk8s.io/v1alpha2` (Kyverno default) and `openreports.io/v1alpha1`. Both per-resource reports (`scope`, Kyverno ≥ 1.10) and older aggregated reports (`results[].resources`) are read.

Tested locally with **Argo CD v3.6.4** and **Kyverno v1.20.0**. Kyverno 1.20 no longer accepts the legacy `kyverno.io` `ClusterPolicy` and `Policy` types, so the demo policies are CEL `ValidatingPolicy` (`policies.kyverno.io/v1`). The extension reads reports and doesn't depend on the policy type.

## Layout

| Path | What |
| --- | --- |
| `ui/` | TypeScript + React UI extension, built with webpack into `ui/dist/resources/kyverno/extension-kyverno.js` |
| `backend/` | Go service with no dependencies beyond the standard library, plus `Dockerfile` (runs vet and tests) |
| `deploy/backend.yaml` | Backend Deployment, Service, RBAC, NetworkPolicy |
| `deploy/local/` | Helm values and demo policies and app for the local environment |
| `hack/` | Local environment scripts (bash; on Windows run them from Git Bash) |
| `docs/` | Logo, social preview image, screenshots |

## Local development

Requirements: Docker, minikube, kubectl, helm, Node 20+. Go is optional, because the image build compiles and tests the backend.

```bash
bash hack/up.sh            # minikube profile "kyverno-ext" + Kyverno + Argo CD + extension + demo app
bash hack/port-forward.sh  # http://localhost:8080, user admin, password printed by up.sh
```

> **Windows:** in PowerShell, `bash` usually starts **WSL**, which has neither kubectl nor the `kyverno-ext` context. Run the `.sh` scripts from **Git Bash**, or in PowerShell use `& "C:\Program Files\Git\bin\bash.exe" hack/up.sh`. To open the UI from PowerShell: `.\hack\port-forward.ps1` (it also prints the admin password).

The scripts always pass `--context kyverno-ext` and start minikube with `--keep-context`, so your current kubectl context is not changed.

Open the `guestbook` application. The **POLICIES** item is in the status panel, and the **Kyverno** tab appears when you click the Deployment or its Pods. The first reports appear a few seconds after the app syncs.

Iterating:

```bash
bash hack/ui.sh       # rebuild the UI bundle, update the ConfigMap, restart argocd-server
bash hack/backend.sh  # rebuild the backend image in minikube and roll it out
bash hack/down.sh     # delete the minikube profile
bash hack/demo-remote-cluster.sh  # optional: register minikube again as "edge-demo" to try remote clusters
```

Backend tests without Go installed:

```bash
docker run --rm -v "$PWD/backend:/src" -w /src golang:1.25-alpine go test ./...
```

## Installation

Tested with Argo CD v3.6 and Kyverno v1.20 (policy reports enabled). Older versions may work but are untested. Step 2 uses the Argo CD Helm chart; the equivalent ConfigMap changes are listed below it.

For release v0.1.1 (the links work after it is published):

**1. Backend** (into the `argocd` namespace):

```bash
kubectl apply -k "https://github.com/d9705996/argocd-extension-kyverno//deploy?ref=v0.1.1"
```

This installs a Deployment, Service, NetworkPolicy and a read-only ClusterRole (policy reports, Kyverno policies and exceptions, Argo CD applications). If Argo CD runs in another namespace, change `namespace` and `ARGOCD_NAMESPACE` in `deploy/backend.yaml`.

**2. Argo CD:** merge [`deploy/argocd-values.yaml`](deploy/argocd-values.yaml) into your Argo CD Helm values and upgrade:

```bash
helm upgrade argocd argo/argo-cd -n argocd -f your-values.yaml -f argocd-values.yaml
```

It enables the proxy extension, points `kyverno` at the backend, grants `extensions, invoke, kyverno` to `role:admin` and `role:readonly` (adjust to your roles), and installs the UI bundle from the GitHub release with its checksum.

Without Helm, make the same changes by hand:
- `argocd-cmd-params-cm`: `server.enable.proxy.extension: "true"`
- `argocd-cm`: the `extension.config` block from `argocd-values.yaml`
- `argocd-rbac-cm`: `p, <role>, extensions, invoke, kyverno, allow`
- UI bundle: extract [`extension-kyverno.tar`](https://github.com/d9705996/argocd-extension-kyverno/releases) into `/tmp/extensions/` of argocd-server (for example with an init container running [argocd-extension-installer](https://github.com/argoproj-labs/argocd-extension-installer)).

**3. Remote clusters** (optional): see [Remote clusters](#remote-clusters).

Reload the Argo CD UI: applications get a Kyverno status panel and resource tab, and the sidebar a "Policies" page.

## Releasing (maintainers)

1. Run **Prepare release** from the default branch in GitHub Actions, providing a
   version such as `v1.2.3` or `v1.2.3-rc.1`. Review and merge the generated PR.
   If the intended version is already present, no PR is needed.
2. Tag the merged commit and push the tag:
   ```bash
   git tag v1.2.3 <merged-commit>
   git push origin v1.2.3
   ```
3. The release workflow checks that the tag matches the deployment and UI
   versions, runs the checks, publishes `extension-kyverno.tar` and
   `checksums.txt`, and pushes the backend image for `linux/amd64` and
   `linux/arm64`. Stable releases also update the image's `latest` tag;
   prereleases do not. Publish stable releases in order, one at a time, to avoid
   moving `latest` backwards. GitHub generates the release notes.

The workflows need permission to write repository contents and packages. Enable
Actions to create pull requests in the repository settings and make the GHCR
package public after its first publication. A PR created with `GITHUB_TOKEN`
requires someone with write access to approve its CI workflow runs. Tags must
point to commits on the default branch.

If publication fails, inspect the workflow before retrying. An image may
already have been pushed. If a draft release was left behind, delete that draft
and rerun the failed workflow; do not delete a published release to retry.
Release tags and image tags should not be reused for different commits.

For a local build, run `bash hack/release.sh v1.2.3`; add `--push` to push the
image using an existing Docker login. The version must match the checked-out
manifests. The default image includes the Kyverno CLI but not cloud credential
plugins; see [Remote clusters](#remote-clusters) for the optional image variant.

## Security model

Argo CD authenticates the user and checks `get` on the application and `invoke` on the `kyverno` extension before it forwards a request. The backend then:

- serves only the application named in the header, read from the cluster;
- for the per-resource endpoint, allows only that application's managed resources or resources in its namespaces (for Pods and ReplicaSets, which are children of managed resources);
- returns the policy and exception inventory to anyone who may invoke the extension for at least one application. Policies are cluster-wide governance objects, so this exposes their definitions (not any workload data) to all extension users;
- trusts the `Argocd-*` headers, so it **must only be reachable from argocd-server**. The included NetworkPolicy enforces this when your CNI supports it.
- with remote clusters enabled, may list Secrets in the Argo CD namespace (RBAC can't narrow `list` to a label). It only requests secrets labelled as Argo CD clusters, caches the clients in memory, and uses them only for `GET`s of reports, policies and exceptions. The credentials are Argo CD's own, which usually have wide rights on the remote clusters, so treat the backend like argocd-server.
- for the pre-sync check, evaluates manifests sent by the browser (any user allowed to invoke the extension for the application can send any manifests). It never applies them: the Kyverno CLI runs offline without cluster credentials, with size (8 MiB, 2000 manifests), time and concurrency limits. What a user learns is whether manifests pass the cluster's policies, which the Policies tab already shows.
- runs credential plugins only from the `ALLOWED_EXEC_COMMANDS` list, with the command and arguments of the Argo CD cluster secret (as Argo CD itself does).

## Limitations / next steps

- Cloud credential plugins (EKS / GKE / AKS) are covered by unit tests with a fake plugin and `argocd-k8s-auth` is checked to run in the image, but they have not been tested against real cloud clusters.
- The pre-sync check covers validating CEL policies only (see [Pre-sync check](#pre-sync-check)).
- The application summary counts managed resources only (Deployment, not its Pods) to avoid duplicates through Kyverno's autogen rules.
- Read only. A possible next step is creating PolicyExceptions from the UI.

## License

[Apache License 2.0](LICENSE).
