import { AppEntry } from '../api';
import { Application, Outcome, PolicyResult, Summary } from '../types';

export const appKey = (app: Application) => `${app.metadata.namespace || 'argocd'}/${app.metadata.name}`;

export const emptySummary = (): Summary => ({ pass: 0, fail: 0, warn: 0, error: 0, skip: 0 });

// Share of evaluated checks that passed; skips are not evaluations. null when
// nothing was evaluated (no claim either way).
export function compliance(s: Summary): number | null {
  const evaluated = s.pass + s.fail + s.warn + s.error;
  return evaluated === 0 ? null : s.pass / evaluated;
}

export const violations = (s: Summary) => s.fail + s.error + s.warn;
export const isViolation = (r: Outcome) => r === 'fail' || r === 'error' || r === 'warn';

const SEVERITY_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };
export const severityRank = (sev?: string) => (sev && sev in SEVERITY_RANK ? SEVERITY_RANK[sev] : 5);

export interface Violation extends PolicyResult {
  app: Application;
  cluster: string;
}

// Exceptions are namespaced objects of one cluster; reports name them only.
export const exceptionKey = (cluster: string | undefined, name: string) => `${cluster || ''}|${name}`;

export interface PolicyStat {
  policy: string;
  category?: string;
  severity?: string;
  summary: Summary;
  clusters: Map<string, Summary>; // the same policy name per cluster
  apps: Set<string>; // apps with a violation of this policy
  violations: Violation[];
}

export interface AppStat {
  app: Application;
  cluster: string;
  summary: Summary;
  error?: string;
  remote: boolean; // HTTP 501: its cluster can't be read (remote support off, unsupported auth)
  scanned: boolean;
}

export interface NamespaceStat {
  namespace: string;
  summary: Summary;
}

export interface Fleet {
  total: Summary;
  policies: PolicyStat[]; // most violations first
  apps: AppStat[];
  namespaces: NamespaceStat[]; // lowest compliance first
  resources: number; // distinct resources with results
  exempted: Map<string, Violation[]>; // exceptionKey(cluster, name) -> results it skipped/passed
  scannedApps: number;
  remoteApps: number;
  failedApps: AppStat[]; // could not be scanned for another reason
}

const add = (into: Summary, r: Outcome) => (into[r] = (into[r] || 0) + 1);

export function buildFleet(entries: AppEntry[], clusterOf: (a: Application) => string): Fleet {
  const total = emptySummary();
  const byPolicy = new Map<string, PolicyStat>();
  const byNamespace = new Map<string, Summary>();
  const resources = new Set<string>();
  const exempted = new Map<string, Violation[]>();
  const apps: AppStat[] = [];

  for (const e of entries) {
    const cluster = clusterOf(e.app);
    if (!e.data) {
      const status = (e.error as any)?.status;
      apps.push({ app: e.app, cluster, summary: emptySummary(), error: e.error?.message, remote: status === 501, scanned: false });
      continue;
    }
    apps.push({ app: e.app, cluster, summary: e.data.summary, scanned: true, remote: false });

    for (const r of e.data.results) {
      add(total, r.result);
      for (const ex of r.exceptions || []) {
        const k = exceptionKey(cluster, ex);
        if (!exempted.has(k)) exempted.set(k, []);
        exempted.get(k)!.push({ ...r, app: e.app, cluster });
      }
      resources.add(`${appKey(e.app)}|${r.resource.group}/${r.resource.kind}/${r.resource.namespace}/${r.resource.name}`);
      const ns = r.resource.namespace || '(cluster)';
      if (!byNamespace.has(ns)) byNamespace.set(ns, emptySummary());
      add(byNamespace.get(ns)!, r.result);

      let p = byPolicy.get(r.policy);
      if (!p) {
        p = { policy: r.policy, category: r.category, severity: r.severity, summary: emptySummary(), clusters: new Map(), apps: new Set(), violations: [] };
        byPolicy.set(r.policy, p);
      }
      add(p.summary, r.result);
      if (!p.clusters.has(cluster)) p.clusters.set(cluster, emptySummary());
      add(p.clusters.get(cluster)!, r.result);
      p.category = p.category || r.category;
      p.severity = p.severity || r.severity;
      if (isViolation(r.result)) {
        p.apps.add(appKey(e.app));
        p.violations.push({ ...r, app: e.app, cluster });
      }
    }
  }

  const policies = [...byPolicy.values()].sort(
    (a, b) =>
      violations(b.summary) - violations(a.summary) ||
      severityRank(a.severity) - severityRank(b.severity) ||
      a.policy.localeCompare(b.policy),
  );
  const pct = (s: Summary) => compliance(s) ?? 2;
  const namespaces = [...byNamespace.entries()]
    .map(([namespace, summary]) => ({ namespace, summary }))
    .sort((a, b) => pct(a.summary) - pct(b.summary) || a.namespace.localeCompare(b.namespace));

  return {
    total,
    policies,
    apps,
    namespaces,
    resources: resources.size,
    exempted,
    scannedApps: apps.filter((a) => a.scanned).length,
    remoteApps: apps.filter((a) => a.remote).length,
    failedApps: apps.filter((a) => !a.scanned && !a.remote && a.error),
  };
}

// What happens if an Audit / Warn policy is switched to Enforce (Deny): every
// resource that fails it now is rejected at its next create or update, for
// example the next Argo CD sync that changes it. Exempted results (skip) stay
// allowed, since exceptions also apply in Enforce mode.
export interface Readiness {
  state: 'enforced' | 'ready' | 'blocked' | 'no-data' | 'n/a';
  blockers: number; // failing / erroring results
  apps: number; // applications with at least one blocker
}

export function enforceReadiness(actions: string[] | undefined, summary: Summary, cluster: string | undefined, found: Violation[]): Readiness {
  if (!actions || actions.length === 0) return { state: 'n/a', blockers: 0, apps: 0 };
  if (actions.includes('Deny')) return { state: 'enforced', blockers: 0, apps: 0 };
  if (!actions.includes('Audit') && !actions.includes('Warn')) return { state: 'n/a', blockers: 0, apps: 0 };
  const blockers = summary.fail + summary.error;
  if (blockers === 0) return { state: summary.pass > 0 ? 'ready' : 'no-data', blockers: 0, apps: 0 };
  const apps = new Set(found.filter((v) => (v.result === 'fail' || v.result === 'error') && (!cluster || v.cluster === cluster)).map((v) => appKey(v.app)));
  return { state: 'blocked', blockers, apps: apps.size };
}
