import * as React from 'react';
import { Application, EvaluateResponse, ExceptionInfo, InventoryResponse, PolicyInfo, ReportsResponse, ResourceRef } from './types';

const EXTENSION = 'kyverno';
const REFRESH_MS = 30_000;
// Parallel proxy calls when scanning every application. The backend serves
// them from its in-memory report cache, so the limit protects argocd-server.
const FLEET_CONCURRENCY = 12;
// While scanning, re-render at most this often (each render recomputes the
// whole dashboard).
const PUBLISH_MS = 300;

export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

// Resolve against <base href> so Argo CD served under a sub path still works.
export function argoURL(path: string): URL {
  return new URL(path.replace(/^\//, ''), document.baseURI);
}

async function call<T>(url: URL, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url.toString(), { credentials: 'same-origin', ...init });
  if (!res.ok) {
    let msg = '';
    const text = await res.text().catch(() => '');
    try {
      msg = JSON.parse(text).error || '';
    } catch {
      msg = text.trim(); // Argo CD's own errors are plain text
    }
    if ((res.status === 401 || res.status === 403) && !msg) {
      msg = 'Permission denied. Your Argo CD role needs "extensions, invoke, kyverno".';
    }
    throw new ApiError(msg || `HTTP ${res.status}`, res.status);
  }
  return res.json();
}

// Argo CD authorizes every proxy call through an application the user can read.
function appHeaders(app: Application): Record<string, string> {
  return {
    'Argocd-Application-Name': `${app.metadata.namespace || 'argocd'}:${app.metadata.name}`,
    'Argocd-Project-Name': app.spec.project || 'default',
  };
}

export function fetchReports(app: Application, resource?: ResourceRef): Promise<ReportsResponse> {
  const url = argoURL(`extensions/${EXTENSION}/api/v1/reports`);
  if (resource) {
    url.searchParams.set('group', resource.group);
    url.searchParams.set('kind', resource.kind);
    url.searchParams.set('namespace', resource.namespace || '');
    url.searchParams.set('name', resource.name);
  }
  return call(url, { headers: appHeaders(app) });
}

// Policies and exceptions of the cluster the backend runs in. The application
// only serves Argo CD's authorization of the proxy call.
export function fetchInventory(app: Application): Promise<InventoryResponse> {
  return call(argoURL(`extensions/${EXTENSION}/api/v1/inventory`), { headers: appHeaders(app) });
}

// Desired (target) manifests of an application, read with the user's own
// Argo CD rights.
export async function fetchManifests(app: Application): Promise<string[]> {
  const url = argoURL(`api/v1/applications/${encodeURIComponent(app.metadata.name)}/manifests`);
  if (app.metadata.namespace) url.searchParams.set('appNamespace', app.metadata.namespace);
  const body = await call<{ manifests?: string[] | null }>(url);
  return body.manifests || [];
}

// Pre-sync check: evaluates the desired manifests against the policies of the
// application's cluster (offline, with the Kyverno CLI in the backend).
export function evaluateManifests(app: Application, manifests: string[]): Promise<EvaluateResponse> {
  return call(argoURL(`extensions/${EXTENSION}/api/v1/evaluate`), {
    method: 'POST',
    headers: { ...appHeaders(app), 'Content-Type': 'application/json' },
    body: JSON.stringify({ manifests }),
  });
}

export interface ClusterInventory {
  cluster: string; // as the dashboard names it (clusterResolver)
  data?: InventoryResponse;
  error?: Error;
}

export interface InventoryState {
  clusters: ClusterInventory[];
  policies: PolicyInfo[]; // every cluster's, each tagged with its cluster
  exceptions: ExceptionInfo[];
  loaded: boolean; // at least one cluster answered
  loading: boolean;
}

// Policies and exceptions of every cluster in view. Each cluster is asked
// through one application deployed to it: the backend reads the inventory of
// that application's cluster, and Argo CD authorizes the call through it.
export function useInventories(probes: Array<{ cluster: string; app: Application }>, tick = 0): InventoryState {
  const [clusters, setClusters] = React.useState<ClusterInventory[]>([]);
  const [loading, setLoading] = React.useState(true);
  const key = probes.map((p) => `${p.cluster}=${p.app.metadata.namespace}/${p.app.metadata.name}`).join(',');
  React.useEffect(() => {
    if (probes.length === 0) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    Promise.all(
      probes.map((p) =>
        fetchInventory(p.app).then(
          (data): ClusterInventory => ({ cluster: p.cluster, data }),
          (error): ClusterInventory => ({ cluster: p.cluster, error }),
        ),
      ),
    ).then((list) => {
      if (cancelled) return;
      setClusters(list);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick]);
  return React.useMemo(() => {
    const ok = clusters.filter((c) => c.data);
    return {
      clusters,
      policies: ok.flatMap((c) => c.data!.policies.map((p) => ({ ...p, cluster: c.cluster }))),
      exceptions: ok.flatMap((c) => c.data!.exceptions.map((e) => ({ ...e, cluster: c.cluster }))),
      loaded: ok.length > 0,
      loading,
    };
  }, [clusters, loading]);
}

// Link that opens a resource inside its application, with the Kyverno tab
// selected (resource tabs are keyed extension-<index>; we register one per kind).
export function resourceLink(app: Application, r: ResourceRef): string {
  const url = argoURL(`applications/${app.metadata.namespace || 'argocd'}/${app.metadata.name}`);
  url.searchParams.set('node', `${r.group}/${r.kind}/${r.namespace || ''}/${r.name}/0`);
  url.searchParams.set('tab', 'extension-0');
  return url.toString();
}

export interface Cluster {
  server: string;
  name: string;
}

// Clusters registered in Argo CD (RBAC filtered). Used only to label and filter
// applications; empty if the user may not list clusters.
export async function fetchClusters(): Promise<Cluster[]> {
  try {
    const url = argoURL('api/v1/clusters');
    const body = await call<{ items: Cluster[] | null }>(url);
    return (body.items || []).map((c) => ({ server: c.server, name: c.name }));
  } catch {
    return [];
  }
}

// Applications the current user can see (Argo CD applies RBAC), minimal fields.
export async function fetchApplications(): Promise<Application[]> {
  const url = argoURL('api/v1/applications');
  url.searchParams.set('fields', 'items.metadata.name,items.metadata.namespace,items.spec.project,items.spec.destination');
  const body = await call<{ items: Application[] | null }>(url);
  return (body.items || []).sort((a, b) => a.metadata.name.localeCompare(b.metadata.name));
}

export interface ReportsState {
  data?: ReportsResponse;
  error?: ApiError | Error;
  loading: boolean;
  updatedAt?: Date; // last successful load
  reload: () => void;
}

// Fetches reports and refreshes them periodically while mounted.
export function useReports(app: Application, resource?: ResourceRef): ReportsState {
  const [state, setState] = React.useState<Omit<ReportsState, 'reload'>>({ loading: true });
  const [tick, setTick] = React.useState(0);
  const key = JSON.stringify([app.metadata.namespace, app.metadata.name, resource]);

  // Switching to another app or resource must not show the previous one's
  // results while the new ones load.
  const shownKey = React.useRef(key);
  if (shownKey.current !== key) {
    shownKey.current = key;
    setState({ loading: true });
  }

  React.useEffect(() => {
    let cancelled = false;
    const load = () => {
      setState((s) => (s.loading ? s : { ...s, loading: true }));
      return fetchReports(app, resource).then(
        (data) => !cancelled && setState({ data, loading: false, updatedAt: new Date() }),
        (error) => !cancelled && setState((s) => ({ data: s.data, updatedAt: s.updatedAt, error, loading: false })),
      );
    };
    load();
    const timer = window.setInterval(load, REFRESH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick]);

  return { ...state, reload: () => setTick((t) => t + 1) };
}

export interface AppEntry {
  app: Application;
  data?: ReportsResponse;
  error?: ApiError | Error;
}

export interface FleetState {
  entries: AppEntry[];
  clusters: Cluster[];
  total: number; // applications found
  done: number; // applications scanned so far
  loading: boolean;
  error?: Error; // listing applications failed
  updatedAt?: Date;
  reload: () => void;
}

// Reports for every application the user can see. One proxy call per
// application keeps Argo CD's per-application RBAC in force.
export function useFleet(): FleetState {
  const [state, setState] = React.useState<Omit<FleetState, 'reload'>>({ entries: [], clusters: [], total: 0, done: 0, loading: true });
  const [tick, setTick] = React.useState(0);
  const prevEntries = React.useRef<AppEntry[]>([]);
  prevEntries.current = state.entries;

  React.useEffect(() => {
    let cancelled = false;
    setState((s) => ({ ...s, loading: true, error: undefined }));
    (async () => {
      let apps: Application[];
      let clusters: Cluster[];
      try {
        [apps, clusters] = await Promise.all([fetchApplications(), fetchClusters()]);
      } catch (error: any) {
        if (!cancelled) setState({ entries: [], clusters: [], total: 0, done: 0, loading: false, error });
        return;
      }
      // On refresh, keep showing each application's previous results until
      // its new ones arrive, instead of dropping the whole page to zero.
      const previous = new Map(prevEntries.current.map((e) => [`${e.app.metadata.namespace}/${e.app.metadata.name}`, e]));
      const entries: AppEntry[] = apps.map((app) => {
        const p = previous.get(`${app.metadata.namespace}/${app.metadata.name}`);
        return p?.data ? { app, data: p.data } : { app };
      });
      let next = 0;
      let done = 0;
      let lastPublish = 0;
      let pending: number | undefined;
      const publishNow = () => {
        lastPublish = Date.now();
        pending = undefined;
        if (!cancelled) setState({ entries: [...entries], clusters, total: apps.length, done, loading: done < apps.length, updatedAt: new Date() });
      };
      const publish = () => {
        if (done >= apps.length) {
          window.clearTimeout(pending);
          publishNow(); // always show the final state at once
        } else if (pending === undefined) {
          pending = window.setTimeout(publishNow, Math.max(0, PUBLISH_MS - (Date.now() - lastPublish)));
        }
      };
      publishNow();
      const worker = async () => {
        while (next < apps.length && !cancelled) {
          const i = next++;
          try {
            entries[i] = { app: apps[i], data: await fetchReports(apps[i]) };
          } catch (error: any) {
            entries[i] = { app: apps[i], error };
          }
          done++;
          publish();
        }
      };
      await Promise.all(Array.from({ length: Math.min(FLEET_CONCURRENCY, apps.length) }, worker));
    })();
    return () => {
      cancelled = true;
    };
  }, [tick]);

  return { ...state, reload: () => setTick((t) => t + 1) };
}

// Single application wrapped as a fleet, so the dashboard views serve both the
// global page and the per-application view.
export function useAppAsFleet(app: Application): FleetState {
  const r = useReports(app);
  // Stable references, so the dashboard's memoized views recompute only when
  // the data changes, not on every render.
  const entries = React.useMemo(() => [{ app, data: r.data, error: r.data ? undefined : r.error }], [app, r.data, r.error]);
  return {
    entries,
    clusters: NO_CLUSTERS,
    total: 1,
    done: r.data ? 1 : 0,
    loading: r.loading,
    updatedAt: r.updatedAt,
    reload: r.reload,
  };
}

const NO_CLUSTERS: Cluster[] = [];
