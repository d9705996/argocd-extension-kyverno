import * as React from 'react';
import { InventoryState } from '../api';
import { PolicyInfo, Summary } from '../types';
import { Filters } from './filters';
import { Fleet, Readiness, emptySummary, enforceReadiness, severityRank, violations } from './model';
import { ComplianceCell, ModeTags, ReadinessTag, ReadyTag, SeverityTag } from './viz';

type Mode = 'all' | 'enforce' | 'audit' | 'ready' | 'other';

interface Row {
  key: string;
  name: string;
  cluster: string;
  info?: PolicyInfo;
  severity?: string;
  summary: Summary; // results of this policy on this cluster, current selection
  exceptions: number;
  readiness: Readiness;
}

const modeOf = (p?: PolicyInfo): Mode =>
  !p ? 'other' : p.actions.includes('Deny') ? 'enforce' : p.actions.includes('Audit') || p.actions.includes('Warn') ? 'audit' : 'other';

// Every policy of every cluster in view, whether or not it produced results,
// joined with the results of the current selection on that cluster.
export function Policies(props: { inventory: InventoryState; fleet: Fleet; filters: Filters; embedded: boolean; openPolicy: (name: string) => void }) {
  const { inventory, fleet, filters, openPolicy, embedded } = props;
  const [mode, setMode] = React.useState<Mode>('all');
  const inCluster = (c?: string) => !filters.cluster || c === filters.cluster;

  const read = inventory.clusters.filter((c) => inCluster(c.cluster));
  const failed = read.filter((c) => c.error);
  const clusterNames = [...new Set(read.map((c) => c.cluster))].sort();
  const multi = !embedded && clusterNames.length > 1;

  const stats = new Map(fleet.policies.map((p) => [p.policy, p]));
  const exceptionCount = (name: string, cluster: string) =>
    inventory.exceptions.filter((e) => e.cluster === cluster && e.policies.some((r) => r.name === name)).length;
  const rows: Row[] = [];
  const seen = new Set<string>();
  for (const info of inventory.policies) {
    const cluster = info.cluster || '';
    if (!inCluster(cluster)) continue;
    const stat = stats.get(info.name);
    const key = `${cluster}|${info.namespace || ''}|${info.kind}|${info.name}`;
    seen.add(`${cluster}|${info.name}`);
    rows.push({
      key,
      name: info.name,
      cluster,
      info,
      severity: info.severity || stat?.severity,
      summary: stat?.clusters.get(cluster) || emptySummary(),
      exceptions: exceptionCount(info.name, cluster),
      readiness: enforceReadiness(info.actions, stat?.clusters.get(cluster) || emptySummary(), cluster, stat?.violations || []),
    });
  }
  // Policies that only appear in reports (definition not readable).
  for (const st of fleet.policies) {
    st.clusters.forEach((summary, cluster) => {
      if (!inCluster(cluster) || seen.has(`${cluster}|${st.policy}`)) return;
      rows.push({ key: `${cluster}|reports|${st.policy}`, name: st.policy, cluster, severity: st.severity, summary, exceptions: exceptionCount(st.policy, cluster), readiness: enforceReadiness(undefined, summary, cluster, []) });
    });
  }

  const q = filters.q.trim().toLowerCase();
  const visible = rows
    .filter((r) => mode === 'all' || (mode === 'ready' ? r.readiness.state === 'ready' : modeOf(r.info) === mode))
    .filter((r) => !filters.severity || r.severity === filters.severity)
    .filter((r) => !filters.namespace || !r.info?.namespace || r.info.namespace === filters.namespace)
    .filter((r) => !q || [r.name, r.cluster, r.info?.title, r.info?.description, r.info?.category, r.info?.kind].some((s) => s && s.toLowerCase().includes(q)))
    .sort(
      (a, b) =>
        violations(b.summary) - violations(a.summary) ||
        severityRank(a.severity) - severityRank(b.severity) ||
        a.name.localeCompare(b.name) ||
        a.cluster.localeCompare(b.cluster),
    );

  const counts = {
    all: rows.length,
    enforce: rows.filter((r) => modeOf(r.info) === 'enforce').length,
    audit: rows.filter((r) => modeOf(r.info) === 'audit').length,
    other: rows.filter((r) => modeOf(r.info) === 'other').length,
    ready: rows.filter((r) => r.readiness.state === 'ready').length,
  };
  const notReady = rows.filter((r) => r.info?.ready === false).length;

  return (
    <div>
      {failed.map((c) => (
        <div key={c.cluster} className={(c.error as any)?.status === 501 ? 'kyd-notice' : 'kyd-error'}>
          <i className='fa fa-cloud' style={{ color: '#F4C030', marginRight: 6 }} />
          Policies of <strong>{c.cluster}</strong> can't be read: {c.error!.message}
        </div>
      ))}

      <div className='kyd-toolbar'>
        <div className='kyd-seg'>
          {(
            [
              ['all', 'All'],
              ['enforce', 'Enforce'],
              ['audit', 'Audit'],
              ['ready', 'Ready to enforce'],
              ['other', 'Other'],
            ] as Array<[Mode, string]>
          ).map(([m, label]) => (
            <button key={m} className={mode === m ? 'kyd-seg--on' : ''} onClick={() => setMode(m)}>
              {label} <span className='kyd-muted'>{counts[m]}</span>
            </button>
          ))}
        </div>
        {notReady > 0 && (
          <span className='kyd-sev' style={{ color: '#E96D76' }}>
            <i className='fa fa-times-circle' /> {notReady} not ready
          </span>
        )}
        <span style={{ flex: 1 }} />
        {!embedded && clusterNames.length > 0 && (
          <span className='kyd-muted' style={{ display: 'inline-flex', gap: 4, alignItems: 'center', flexWrap: 'wrap' }}>
            {clusterNames.length === 1 ? 'cluster' : 'clusters'}
            {clusterNames.map((c) => (
              <span key={c} className='kyd-tag'>
                {c}
              </span>
            ))}
          </span>
        )}
      </div>

      {inventory.loading && !inventory.loaded ? (
        <div className='kyd-card kyd-empty'>
          <i className='fa fa-circle-notch fa-spin' />
          Loading policies…
        </div>
      ) : visible.length === 0 ? (
        <div className='kyd-card kyd-empty'>
          <i className='fa fa-gavel' />
          No policies match.
        </div>
      ) : (
        <div className='kyd-card'>
          <div className='kyd-card__body--flush'>
            <table className='kyd-table'>
              <thead>
                <tr>
                  <th>Policy</th>
                  {multi && <th>Cluster</th>}
                  <th>Type</th>
                  <th>Mode</th>
                  <th>Severity</th>
                  <th>Applies to</th>
                  <th>Status</th>
                  <th title='What switching this policy to Enforce would reject'>Enforce readiness</th>
                  <th className='kyd-right'>Violations</th>
                  <th className='kyd-right'>Exceptions</th>
                  <th className='kyd-right'>Compliance</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => {
                  const s = r.summary;
                  const kinds = r.info ? [...(r.info.resources || []), ...(r.info.autogen || [])] : [];
                  return (
                    <tr key={r.key} style={{ cursor: 'pointer' }} onClick={() => openPolicy(r.name)}>
                      <td>
                        <div className='kyd-link'>{r.info?.title || r.name}</div>
                        {r.info?.title && <div className='kyd-muted'>{r.name}</div>}
                      </td>
                      {multi && (
                        <td>
                          <span className='kyd-tag'>{r.cluster}</span>
                        </td>
                      )}
                      <td className='kyd-muted'>
                        {r.info ? r.info.kind.replace(/Policy$/, '') : 'reports only'}
                        {r.info?.legacy && ' (legacy)'}
                        {r.info?.namespace && <div>ns: {r.info.namespace}</div>}
                      </td>
                      <td>
                        <ModeTags actions={r.info?.actions} />
                      </td>
                      <td>
                        <SeverityTag severity={r.severity} />
                      </td>
                      <td className='kyd-muted' title={kinds.join(', ')} style={{ maxWidth: 220 }}>
                        {kinds.length === 0 ? '—' : kinds.length > 3 ? `${kinds.slice(0, 3).join(', ')} +${kinds.length - 3}` : kinds.join(', ')}
                      </td>
                      <td>
                        <ReadyTag ready={r.info?.ready} status={r.info?.status} />
                      </td>
                      <td>
                        <ReadinessTag readiness={r.readiness} />
                      </td>
                      <td className='kyd-right kyd-num' style={{ color: violations(s) ? '#E96D76' : undefined, fontWeight: violations(s) ? 600 : 400 }}>
                        {violations(s)}
                      </td>
                      <td className='kyd-right kyd-num'>{r.exceptions || <span className='kyd-muted'>0</span>}</td>
                      <td className='kyd-right'>
                        {s.pass + violations(s) > 0 ? <ComplianceCell summary={s} /> : <span className='kyd-muted'>no results</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
