import * as React from 'react';
import { argoURL } from '../api';
import { COLORS } from '../colors';
import { Filters } from './filters';
import { AppStat, Fleet, appKey, compliance, violations } from './model';
import { ComplianceCell, HBarList, HeroKpi, Kpi, Legend, ResultBar, SeverityTag, complianceColor, formatPct } from './viz';

export const appLink = (ns: string | undefined, name: string) => argoURL(`applications/${ns || 'argocd'}/${name}`).toString();

type SortKey = 'name' | 'cluster' | 'project' | 'namespace' | 'violations' | 'compliance';

export function Health(props: {
  fleet: Fleet;
  embedded: boolean;
  setFilter: (k: keyof Filters, v: string) => void;
  openPolicy: (policy: string) => void;
}) {
  const { fleet, embedded, setFilter, openPolicy } = props;
  const t = fleet.total;
  const evaluated = t.pass + t.fail + t.warn + t.error;

  if (evaluated === 0) {
    // Still list the applications: their row says why there is nothing
    // (remote cluster, error, not scanned yet).
    return (
      <div className='kyd-stack'>
        <div className='kyd-card kyd-empty'>
          <i className='fa fa-shield-alt' />
          No policy results for this selection. Results appear once Kyverno has evaluated the resources (admission or background
          scan).
        </div>
        {!embedded && fleet.apps.length > 0 && <AppsTable apps={fleet.apps} setFilter={setFilter} />}
      </div>
    );
  }

  const highFails = fleet.policies
    .filter((p) => p.severity === 'high' || p.severity === 'critical')
    .reduce((n, p) => n + p.summary.fail + p.summary.error, 0);
  const violated = fleet.policies.filter((p) => violations(p.summary) > 0);
  const appsWithViolations = fleet.apps.filter((a) => violations(a.summary) > 0).length;
  const maxViolations = Math.max(1, ...violated.map((p) => violations(p.summary)));

  return (
    <div>
      <div className='kyd-kpis'>
        <HeroKpi value={compliance(t)} detail={`${t.pass.toLocaleString()} of ${evaluated.toLocaleString()} checks passing`} />
        <Kpi label='Failing checks' value={t.fail + t.error} icon='fa-times-circle' color={COLORS.fail} detail={t.warn ? `${t.warn} warnings` : 'across all policies'} />
        <Kpi label='High severity' value={highFails} icon='fa-exclamation-triangle' color={COLORS.error} detail='failing high / critical checks' />
        {embedded ? (
          <Kpi label='Policies violated' value={violated.length} of={fleet.policies.length} icon='fa-gavel' detail='policies with at least one violation' />
        ) : (
          <Kpi label='Apps with violations' value={appsWithViolations} of={fleet.scannedApps} icon='fa-th-large' detail={fleet.remoteApps ? `${fleet.remoteApps} on unsupported clusters` : 'scanned applications'} />
        )}
        <Kpi label='Resources evaluated' value={fleet.resources} icon='fa-cubes' detail={`${fleet.policies.length} policies reporting`} />
      </div>

      <div className='kyd-grid2'>
        <div className='kyd-card'>
          <div className='kyd-card__head'>
            <h4 className='kyd-card__title'>Top violated policies</h4>
            <span className='kyd-card__sub'>violations per policy · click for details</span>
          </div>
          <div className='kyd-card__body'>
            {violated.length === 0 ? (
              <div className='kyd-empty' style={{ padding: 20 }}>
                <i className='fa fa-check-circle' style={{ color: COLORS.pass }} />
                No violations
              </div>
            ) : (
              <HBarList
                max={maxViolations}
                rows={violated.slice(0, 8).map((p) => ({
                  key: p.policy,
                  name: p.policy,
                  sub: (
                    <>
                      <SeverityTag severity={p.severity} />
                      {p.category ? ` · ${p.category}` : ''}
                    </>
                  ),
                  value: violations(p.summary),
                  label: String(violations(p.summary)),
                  color: COLORS.fail,
                  title: `${violations(p.summary)} violations in ${p.apps.size} application(s)`,
                  onClick: () => openPolicy(p.policy),
                }))}
              />
            )}
          </div>
        </div>

        <div className='kyd-card'>
          <div className='kyd-card__head'>
            <h4 className='kyd-card__title'>Compliance by namespace</h4>
            <span className='kyd-card__sub'>lowest first · click to filter</span>
          </div>
          <div className='kyd-card__body'>
            <HBarList
              max={1}
              rows={fleet.namespaces.slice(0, 8).map((n) => {
                const c = compliance(n.summary);
                return {
                  key: n.namespace,
                  name: n.namespace,
                  sub: `${n.summary.pass} of ${n.summary.pass + violations(n.summary)} checks passing`,
                  value: c || 0,
                  label: formatPct(c),
                  color: complianceColor(c),
                  onClick: n.namespace === '(cluster)' ? undefined : () => setFilter('namespace', n.namespace),
                };
              })}
            />
          </div>
        </div>
      </div>

      <div className='kyd-stack'>
        {!embedded && <AppsTable apps={fleet.apps} setFilter={setFilter} />}
        <PoliciesTable fleet={fleet} embedded={embedded} openPolicy={openPolicy} />
      </div>
    </div>
  );
}

function AppsTable({ apps, setFilter }: { apps: AppStat[]; setFilter: (k: keyof Filters, v: string) => void }) {
  const [sort, setSort] = React.useState<{ key: SortKey; asc: boolean }>({ key: 'compliance', asc: true });
  const val = (a: AppStat): string | number => {
    switch (sort.key) {
      case 'name':
        return a.app.metadata.name;
      case 'cluster':
        return a.cluster;
      case 'project':
        return a.app.spec.project || '';
      case 'namespace':
        return a.app.spec.destination?.namespace || '';
      case 'violations':
        return a.scanned ? violations(a.summary) : -1;
      case 'compliance':
        return a.scanned ? compliance(a.summary) ?? 2 : 3;
    }
  };
  const sorted = [...apps].sort((a, b) => {
    const x = val(a);
    const y = val(b);
    const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
    return (sort.asc ? c : -c) || a.app.metadata.name.localeCompare(b.app.metadata.name);
  });
  const th = (key: SortKey, label: string, right = false) => (
    <th className={'kyd-sortable' + (right ? ' kyd-right' : '')} onClick={() => setSort({ key, asc: sort.key === key ? !sort.asc : true })}>
      {label} {sort.key === key && <i className={`fa fa-caret-${sort.asc ? 'up' : 'down'}`} />}
    </th>
  );

  return (
    <div className='kyd-card'>
      <div className='kyd-card__head'>
        <h4 className='kyd-card__title'>Applications</h4>
        <span className='kyd-card__sub'>{apps.length}</span>
        <span style={{ flex: 1 }} />
        <Legend />
      </div>
      <div className='kyd-card__body--flush'>
        <table className='kyd-table'>
          <thead>
            <tr>
              {th('name', 'Application')}
              {th('cluster', 'Cluster')}
              {th('project', 'Project')}
              {th('namespace', 'Namespace')}
              <th style={{ width: '22%' }}>Results</th>
              {th('violations', 'Violations', true)}
              {th('compliance', 'Compliance', true)}
            </tr>
          </thead>
          <tbody>
            {sorted.map((a) => (
              <tr key={appKey(a.app)}>
                <td>
                  <a className='kyd-link' href={appLink(a.app.metadata.namespace, a.app.metadata.name)}>
                    {a.app.metadata.name}
                  </a>
                </td>
                <td>
                  <span className='kyd-tag kyd-link' style={{ fontWeight: 400 }} onClick={() => setFilter('cluster', a.cluster)}>
                    {a.cluster}
                  </span>
                </td>
                <td>{a.app.spec.project}</td>
                <td>{a.app.spec.destination?.namespace || <span className='kyd-muted'>—</span>}</td>
                <td>
                  {a.scanned ? (
                    <ResultBar summary={a.summary} />
                  ) : a.remote ? (
                    <span className='kyd-muted' title={a.error}>
                      <i className='fa fa-cloud' /> cluster not readable: {a.error}
                    </span>
                  ) : (
                    <span className='kyd-muted' title={a.error}>
                      {a.error ? <><i className='fa fa-exclamation-circle' /> {a.error}</> : 'scanning…'}
                    </span>
                  )}
                </td>
                <td className='kyd-right kyd-num'>{a.scanned ? violations(a.summary) : ''}</td>
                <td className='kyd-right'>{a.scanned && <ComplianceCell summary={a.summary} />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function PoliciesTable({ fleet, embedded, openPolicy }: { fleet: Fleet; embedded: boolean; openPolicy: (p: string) => void }) {
  return (
    <div className='kyd-card'>
      <div className='kyd-card__head'>
        <h4 className='kyd-card__title'>Policies</h4>
        <span className='kyd-card__sub'>{fleet.policies.length}</span>
        <span style={{ flex: 1 }} />
        <Legend />
      </div>
      <div className='kyd-card__body--flush'>
        <table className='kyd-table'>
          <thead>
            <tr>
              <th>Policy</th>
              <th>Category</th>
              <th>Severity</th>
              <th style={{ width: '24%' }}>Results</th>
              <th className='kyd-right'>Pass</th>
              <th className='kyd-right'>Violations</th>
              {!embedded && <th className='kyd-right'>Apps affected</th>}
              <th className='kyd-right'>Compliance</th>
            </tr>
          </thead>
          <tbody>
            {fleet.policies.map((p) => (
              <tr key={p.policy}>
                <td>
                  <span className='kyd-link' onClick={() => openPolicy(p.policy)}>
                    {p.policy}
                  </span>
                </td>
                <td className='kyd-muted'>{p.category || '—'}</td>
                <td>
                  <SeverityTag severity={p.severity} />
                </td>
                <td>
                  <ResultBar summary={p.summary} />
                </td>
                <td className='kyd-right kyd-num'>{p.summary.pass}</td>
                <td className='kyd-right kyd-num'>{violations(p.summary)}</td>
                {!embedded && <td className='kyd-right kyd-num'>{p.apps.size}</td>}
                <td className='kyd-right'>
                  <ComplianceCell summary={p.summary} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
