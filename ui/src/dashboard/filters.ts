import { AppEntry, Cluster } from '../api';
import { Application, Outcome, PolicyResult, Summary } from '../types';
import { appKey, emptySummary, severityRank } from './model';

export interface Filters {
  cluster: string;
  project: string;
  app: string; // "<namespace>/<name>"
  namespace: string;
  kind: string;
  severity: string;
  q: string;
}

export const FILTER_KEYS: Array<keyof Filters> = ['cluster', 'project', 'app', 'namespace', 'kind', 'severity', 'q'];
export const noFilters = (): Filters => ({ cluster: '', project: '', app: '', namespace: '', kind: '', severity: '', q: '' });
export const activeCount = (f: Filters) => FILTER_KEYS.filter((k) => f[k]).length;

// Filters live in the URL (kyv-* params) so a filtered view can be shared.
const PREFIX = 'kyv-';
export function filtersFromURL(): Filters {
  const p = new URLSearchParams(window.location.search);
  const f = noFilters();
  FILTER_KEYS.forEach((k) => (f[k] = p.get(PREFIX + k) || ''));
  return f;
}
export function filtersToURL(f: Filters) {
  const url = new URL(window.location.href);
  FILTER_KEYS.forEach((k) => (f[k] ? url.searchParams.set(PREFIX + k, f[k]) : url.searchParams.delete(PREFIX + k)));
  window.history.replaceState(window.history.state, '', url.toString());
}

// Display name of an application's destination cluster.
export function clusterResolver(clusters: Cluster[]) {
  const byServer = new Map(clusters.map((c) => [c.server, c.name]));
  return (app: Application): string => {
    const d = app.spec.destination || {};
    if (d.name) return d.name;
    if (d.server) return byServer.get(d.server) || (d.server === 'https://kubernetes.default.svc' ? 'in-cluster' : d.server);
    return 'unknown';
  };
}

function summarize(results: PolicyResult[]): Summary {
  const s = emptySummary();
  results.forEach((r) => (s[r.result as Outcome] = (s[r.result as Outcome] || 0) + 1));
  return s;
}

const resultLevel = (f: Filters) => !!(f.namespace || f.kind || f.severity || f.q);

// Applies the filters and recomputes every summary from the remaining results,
// so all numbers on the page agree with the selection.
export function applyFilters(entries: AppEntry[], f: Filters, clusterOf: (a: Application) => string): AppEntry[] {
  const q = f.q.trim().toLowerCase();
  const keep = (r: PolicyResult, app: Application) =>
    (!f.namespace || r.resource.namespace === f.namespace) &&
    (!f.kind || r.resource.kind === f.kind) &&
    (!f.severity || r.severity === f.severity) &&
    (!q ||
      [r.policy, r.category, r.message, r.resource.name, r.resource.kind, r.resource.namespace, app.metadata.name]
        .filter(Boolean)
        .some((s) => (s as string).toLowerCase().includes(q)));

  const out: AppEntry[] = [];
  for (const e of entries) {
    if (f.cluster && clusterOf(e.app) !== f.cluster) continue;
    if (f.project && e.app.spec.project !== f.project) continue;
    if (f.app && appKey(e.app) !== f.app) continue;
    if (!e.data) {
      // Not scanned: keep it visible unless the namespace filter excludes it.
      if (!f.namespace || e.app.spec.destination?.namespace === f.namespace) out.push(e);
      continue;
    }
    const results = e.data.results.filter((r) => keep(r, e.app));
    if (resultLevel(f) && results.length === 0) continue;
    out.push({ ...e, data: { ...e.data, results, summary: summarize(results) } });
  }
  return out;
}

export interface Option {
  value: string;
  label: string;
  count?: number;
}

// Choices for each filter, from the unfiltered data, with result counts.
export function filterOptions(entries: AppEntry[], clusters: Cluster[], clusterOf: (a: Application) => string) {
  const count = new Map<string, Map<string, number>>();
  const bump = (dim: string, value: string | undefined, n = 1) => {
    if (!value) return;
    const m = count.get(dim) || new Map<string, number>();
    m.set(value, (m.get(value) || 0) + n);
    count.set(dim, m);
  };
  clusters.forEach((c) => bump('cluster', c.name, 0));
  for (const e of entries) {
    const n = e.data ? e.data.results.length : 0;
    bump('cluster', clusterOf(e.app), n);
    bump('project', e.app.spec.project, n);
    bump('app', appKey(e.app), n);
    bump('namespace', e.app.spec.destination?.namespace, 0);
    e.data?.results.forEach((r) => {
      bump('namespace', r.resource.namespace);
      bump('kind', r.resource.kind);
      bump('severity', r.severity);
    });
  }
  const list = (dim: string, label: (v: string) => string = (v) => v, sort?: (a: string, b: string) => number): Option[] =>
    [...(count.get(dim) || new Map()).entries()]
      .sort(([a], [b]) => (sort ? sort(a, b) : a.localeCompare(b)))
      .map(([value, c]) => ({ value, label: label(value), count: c }));
  return {
    cluster: list('cluster'),
    project: list('project'),
    app: list('app', (v) => v.split('/')[1]),
    namespace: list('namespace'),
    kind: list('kind'),
    severity: list('severity', undefined, (a, b) => severityRank(a) - severityRank(b)),
  };
}
