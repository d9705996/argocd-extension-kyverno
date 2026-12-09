import * as React from 'react';
import { resourceLink } from '../api';
import { Badge } from '../components';
import { appLink } from './Health';
import { Fleet, Violation, appKey, severityRank } from './model';
import { Remediation, SeverityTag } from './viz';
import { PolicyInfo } from '../types';

type GroupBy = 'policy' | 'application' | 'namespace';

interface Group {
  key: string;
  title: React.ReactNode;
  meta?: React.ReactNode;
  rank: number;
  items: Violation[];
}

// Violations (fail / error / warn) grouped by policy, application or namespace.
// Filtering happens in the page's filter bar.
export function Violations({
  fleet,
  embedded,
  openPolicy,
  fixes,
}: {
  fleet: Fleet;
  embedded: boolean;
  openPolicy: (p: string) => void;
  fixes: Map<string, PolicyInfo>; // policy name -> definition with a documented fix
}) {
  const [shownFix, setShownFix] = React.useState<Set<string>>(new Set());
  const toggleFix = (k: string) => {
    const next = new Set(shownFix);
    next.has(k) ? next.delete(k) : next.add(k);
    setShownFix(next);
  };
  const [groupBy, setGroupBy] = React.useState<GroupBy>('policy');
  const [sortBy, setSortBy] = React.useState<SortBy>('severity');
  const [collapsed, setCollapsed] = React.useState<Record<string, boolean>>({});
  const [copied, setCopied] = React.useState(false);

  const all = fleet.policies.flatMap((p) => p.violations.map((v) => ({ ...v, severity: v.severity || p.severity, category: v.category || p.category })));
  const groups = group(all, groupBy, openPolicy);
  groups.forEach((g) => g.items.sort(SORTERS[sortBy]));
  const total = all.length;
  const ck = (g: Group) => `${groupBy}:${g.key}`;
  const allCollapsed = groups.length > 0 && groups.every((g) => collapsed[ck(g)]);

  // Export what is on screen: the filtered selection, in display order.
  const rows = () => groups.flatMap((g) => g.items);
  const download = () => {
    const blob = new Blob([toCSV(rows())], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `kyverno-violations-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const copy = () =>
    navigator.clipboard?.writeText(toCSV(rows())).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });

  return (
    <div>
      <div className='kyd-toolbar'>
        <span className='kyd-muted'>Group by</span>
        <div className='kyd-seg'>
          {(['policy', ...(embedded ? [] : ['application']), 'namespace'] as GroupBy[]).map((g) => (
            <button key={g} className={groupBy === g ? 'kyd-seg--on' : ''} onClick={() => setGroupBy(g)}>
              {g[0].toUpperCase() + g.slice(1)}
            </button>
          ))}
        </div>
        <span className='kyd-muted'>Sort by</span>
        <div className='kyd-seg'>
          {(['severity', 'resource', 'result'] as SortBy[]).map((s) => (
            <button key={s} className={sortBy === s ? 'kyd-seg--on' : ''} onClick={() => setSortBy(s)}>
              {s[0].toUpperCase() + s.slice(1)}
            </button>
          ))}
        </div>
        <span style={{ flex: 1 }} />
        {total > 0 && (
          <>
            <button className='kyd-btn kyd-btn--link' onClick={download} title='Download the violations shown as CSV'>
              <i className='fa fa-download' /> CSV
            </button>
            <button className='kyd-btn kyd-btn--link' onClick={copy} title='Copy the violations shown as CSV'>
              <i className={`fa ${copied ? 'fa-check' : 'fa-copy'}`} /> {copied ? 'Copied' : 'Copy'}
            </button>
          </>
        )}
        <span className='kyd-muted'>
          {total} violation{total === 1 ? '' : 's'} in {groups.length} {groupBy === 'policy' ? 'polic' + (groups.length === 1 ? 'y' : 'ies') : groupBy + (groups.length === 1 ? '' : 's')}
        </span>
        {groups.length > 0 && (
          <button className='kyd-btn kyd-btn--link' onClick={() => setCollapsed({ ...collapsed, ...Object.fromEntries(groups.map((g) => [ck(g), !allCollapsed])) })}>
            {allCollapsed ? 'Expand all' : 'Collapse all'}
          </button>
        )}
      </div>

      {groups.length === 0 && (
        <div className='kyd-card kyd-empty'>
          <i className='fa fa-check-circle' style={{ color: '#18BE94' }} />
          No violations for this selection.
        </div>
      )}

      {groups.map((g) => {
        const open = !collapsed[ck(g)];
        return (
          <div key={g.key} className='kyd-card kyd-group'>
            <div className='kyd-group__head' onClick={() => setCollapsed({ ...collapsed, [ck(g)]: open })}>
              <i className={`fa fa-angle-${open ? 'down' : 'right'}`} style={{ width: 10 }} />
              {g.title}
              <span style={{ flex: 1 }} />
              {g.meta}
              <span className='kyd-tab__count'>{g.items.length}</span>
            </div>
            {open && (
              <div className='kyd-group__body'>
                {groupBy === 'policy' && fixes.has(g.key) && (
                  <div style={{ padding: '10px 12px 0' }}>
                    <Remediation text={fixes.get(g.key)!.remediation} url={fixes.get(g.key)!.remediationUrl} />
                  </div>
                )}
                <table className='kyd-table'>
                  <thead>
                    <tr>
                      <th style={{ width: 70 }}>Result</th>
                      {groupBy !== 'policy' && <th>Policy</th>}
                      {groupBy !== 'application' && !embedded && <th>Application</th>}
                      <th>Resource</th>
                      <th>Message</th>
                    </tr>
                  </thead>
                  <tbody>
                    {g.items.map((v, i) => (
                      <tr key={i}>
                        <td>
                          <Badge result={v.result} />
                        </td>
                        {groupBy !== 'policy' && (
                          <td>
                            <div className='kyd-link' onClick={() => openPolicy(v.policy)}>
                              {v.policy}
                            </div>
                            <SeverityTag severity={v.severity} />
                          </td>
                        )}
                        {groupBy !== 'application' && !embedded && (
                          <td>
                            <a className='kyd-link' href={appLink(v.app.metadata.namespace, v.app.metadata.name)}>
                              {v.app.metadata.name}
                            </a>
                          </td>
                        )}
                        <td>
                          <a className='kyd-link' href={resourceLink(v.app, v.resource)} title='Open the resource in Argo CD'>
                            {v.resource.name}
                          </a>
                          <div className='kyd-muted'>
                            {v.resource.kind}
                            {v.resource.namespace && groupBy !== 'namespace' ? ` · ${v.resource.namespace}` : ''}
                          </div>
                        </td>
                        <td style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                          {v.message || <span className='kyd-muted'>—</span>}
                          {groupBy !== 'policy' && fixes.has(v.policy) && (
                            <>
                              <div>
                                <button className='kyd-fix-toggle' onClick={() => toggleFix(`${g.key}|${i}`)}>
                                  <i className='fa fa-wrench' /> {shownFix.has(`${g.key}|${i}`) ? 'hide fix' : 'how to fix'}
                                </button>
                              </div>
                              {shownFix.has(`${g.key}|${i}`) && (
                                <Remediation text={fixes.get(v.policy)!.remediation} url={fixes.get(v.policy)!.remediationUrl} compact />
                              )}
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

type SortBy = 'severity' | 'resource' | 'result';

const RESULT_RANK: Record<string, number> = { fail: 0, error: 1, warn: 2 };
const resourceName = (v: Violation) => `${v.resource.namespace || ''}/${v.resource.kind}/${v.resource.name}`;
const byResource = (a: Violation, b: Violation) => resourceName(a).localeCompare(resourceName(b)) || a.policy.localeCompare(b.policy);
const SORTERS: Record<SortBy, (a: Violation, b: Violation) => number> = {
  severity: (a, b) => severityRank(a.severity) - severityRank(b.severity) || (RESULT_RANK[a.result] ?? 9) - (RESULT_RANK[b.result] ?? 9) || byResource(a, b),
  resource: byResource,
  result: (a, b) => (RESULT_RANK[a.result] ?? 9) - (RESULT_RANK[b.result] ?? 9) || severityRank(a.severity) - severityRank(b.severity) || byResource(a, b),
};

const CSV_COLUMNS: Array<[string, (v: Violation) => string | undefined]> = [
  ['result', (v) => v.result],
  ['severity', (v) => v.severity],
  ['policy', (v) => v.policy],
  ['rule', (v) => v.rule],
  ['category', (v) => v.category],
  ['cluster', (v) => v.cluster],
  ['application', (v) => appKey(v.app)],
  ['project', (v) => v.app.spec.project],
  ['namespace', (v) => v.resource.namespace],
  ['kind', (v) => v.resource.kind],
  ['name', (v) => v.resource.name],
  ['message', (v) => v.message],
];

function toCSV(items: Violation[]): string {
  // Quote every field; a leading =,+,-,@ is prefixed so spreadsheets don't run it as a formula.
  const cell = (s?: string) => {
    let v = s || '';
    if (/^[=+\-@\t\r]/.test(v)) v = "'" + v;
    return `"${v.replace(/"/g, '""')}"`;
  };
  return [CSV_COLUMNS.map(([h]) => h).join(','), ...items.map((v) => CSV_COLUMNS.map(([, f]) => cell(f(v))).join(','))].join('\r\n') + '\r\n';
}

function group(items: Violation[], by: GroupBy, openPolicy: (p: string) => void): Group[] {
  const map = new Map<string, Group>();
  for (const v of items) {
    let key: string;
    let title: React.ReactNode;
    let meta: React.ReactNode = null;
    let rank = 0;
    if (by === 'policy') {
      key = v.policy;
      title = (
        <>
          <SeverityTag severity={v.severity} />
          <strong>{v.policy}</strong>
          {v.category && <span className='kyd-muted'>{v.category}</span>}
        </>
      );
      meta = (
        <span className='kyd-link' style={{ fontSize: 12 }} onClick={(e) => (e.stopPropagation(), openPolicy(v.policy))}>
          details <i className='fa fa-info-circle' />
        </span>
      );
      rank = severityRank(v.severity);
    } else if (by === 'application') {
      key = appKey(v.app);
      title = (
        <>
          <i className='fa fa-th-large kyd-muted' />
          <strong>{v.app.metadata.name}</strong>
          <span className='kyd-muted'>{v.app.spec.project}</span>
        </>
      );
      meta = (
        <a className='kyd-link' style={{ fontSize: 12 }} href={appLink(v.app.metadata.namespace, v.app.metadata.name)} onClick={(e) => e.stopPropagation()}>
          open <i className='fa fa-external-link-alt' />
        </a>
      );
    } else {
      key = v.resource.namespace || '(cluster scoped)';
      title = (
        <>
          <i className='fa fa-folder kyd-muted' />
          <strong>{key}</strong>
        </>
      );
    }
    if (!map.has(key)) map.set(key, { key, title, meta, rank, items: [] });
    map.get(key)!.items.push(v);
  }
  return [...map.values()].sort((a, b) => a.rank - b.rank || b.items.length - a.items.length || a.key.localeCompare(b.key));
}
