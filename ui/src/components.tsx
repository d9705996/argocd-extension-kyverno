import * as React from 'react';
import { ReportsState, resourceLink, useInventories } from './api';
import { COLORS, ORDER } from './colors';
import { DashboardStyles } from './dashboard/styles';
import { ComplianceCell, Remediation, SeverityTag, UpdatedAgo } from './dashboard/viz';
import { Application, Outcome, PolicyInfo, PolicyResult, Summary } from './types';

export { COLORS };

// Styles of the status panel item, which sits in Argo CD's own panel and so
// keeps Argo CD's layout. Everything else uses the dashboard styles.
const CSS = `
.kyv { font-size: 13px; }
.kyv__dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 5px; }
.kyv__badge { color: #fff; border-radius: 3px; padding: 1px 6px; font-size: 11px; text-transform: uppercase; font-weight: 600; }
.kyv__muted { color: #8FA4B1; font-size: 12px; }
`;

export function Styles() {
  return <style>{CSS}</style>;
}

export function Badge({ result }: { result: Outcome }) {
  return (
    <span className='kyv__badge' style={{ background: COLORS[result] || COLORS.skip }}>
      {result}
    </span>
  );
}

export function SummaryCounts({ summary, compact }: { summary: Summary; compact?: boolean }) {
  const shown = ORDER.filter((o) => summary[o] > 0 && (!compact || o !== 'skip'));
  if (shown.length === 0) return <span className='kyv__muted'>no results</span>;
  return (
    <span>
      {shown.map((o) => (
        <span key={o} style={{ marginRight: 10, whiteSpace: 'nowrap' }} title={o}>
          <span className='kyv__dot' style={{ background: COLORS[o] }} />
          {summary[o]} {compact ? '' : o}
        </span>
      ))}
    </span>
  );
}

type GroupBy = 'none' | 'policy';
const LONG_MESSAGE = 160;

// Results of one application (status panel flyout) or one resource (resource
// tab), in the same look as the Policies dashboard.
export function ResultsView({ state, showResource, app }: { state: ReportsState; showResource: boolean; app?: Application }) {
  const { data, error, loading, reload, updatedAt } = state;
  const [filter, setFilter] = React.useState<Outcome | 'all'>('all');
  const [groupBy, setGroupBy] = React.useState<GroupBy>('none');
  // Policy definitions of the app's cluster, for their documented fixes.
  const inventory = useInventories(app ? [{ cluster: '', app }] : []);
  const fixes = React.useMemo(() => {
    const m = new Map<string, PolicyInfo>();
    inventory.policies.forEach((p) => (p.remediation || p.remediationUrl) && !m.has(p.name) && m.set(p.name, p));
    return m;
  }, [inventory.policies]);

  if (loading && !data && !error) {
    return (
      <Frame>
        <div className='kyd-card kyd-empty'>
          <i className='fa fa-circle-notch fa-spin' />
          Loading policy reports…
        </div>
      </Frame>
    );
  }

  const results = data ? data.results : [];
  // A refresh can empty the selected outcome; fall back to all results.
  const active = filter !== 'all' && data && data.summary[filter] === 0 ? 'all' : filter;
  const visible = active === 'all' ? results : results.filter((r) => r.result === active);
  const groups = groupBy === 'policy' ? byPolicy(visible) : [{ key: '', items: visible }];

  return (
    <Frame>
      {error && <div className='kyd-error'>{error.message}</div>}
      {data && (
        <div className='kyd-card kyd-panel-head'>
          <div className='kyd-panel-head__compliance'>
            <span className='kyd-muted'>Compliance</span>
            <ComplianceCell summary={data.summary} />
          </div>
          <div className='kyd-panel-head__chips'>
            <Chip active={active === 'all'} onClick={() => setFilter('all')}>
              All <span className='kyd-chip__n'>{results.length}</span>
            </Chip>
            {ORDER.filter((o) => data.summary[o] > 0).map((o) => (
              <Chip key={o} active={active === o} onClick={() => setFilter(o)}>
                <span className='kyd-dot' style={{ background: COLORS[o] }} />
                {o} <span className='kyd-chip__n'>{data.summary[o]}</span>
              </Chip>
            ))}
          </div>
          <span style={{ flex: 1 }} />
          {results.length > 0 && (
            <div className='kyd-seg'>
              <button className={groupBy === 'none' ? 'kyd-seg--on' : ''} onClick={() => setGroupBy('none')}>
                List
              </button>
              <button className={groupBy === 'policy' ? 'kyd-seg--on' : ''} onClick={() => setGroupBy('policy')}>
                By policy
              </button>
            </div>
          )}
          <UpdatedAgo date={updatedAt} />
          <button className='kyd-btn' onClick={reload} disabled={loading} title='Reload now (also refreshes every 30s)'>
            <i className={`fa fa-redo ${loading ? 'fa-spin' : ''}`} />
          </button>
        </div>
      )}

      {data && results.length === 0 && (
        <div className='kyd-card kyd-empty'>
          <i className='fa fa-shield-alt' />
          No Kyverno policy results yet.
          <div style={{ marginTop: 6, fontSize: 12 }}>Reports appear after Kyverno's admission or background scan has evaluated the resource.</div>
        </div>
      )}

      {visible.length > 0 && (
        <div className='kyd-card'>
          <table className='kyd-table'>
            <thead>
              <tr>
                <th style={{ width: 70 }}>Result</th>
                {showResource && <th>Resource</th>}
                {groupBy !== 'policy' && <th>Policy</th>}
                <th>Message</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <React.Fragment key={g.key}>
                  {g.key && (
                    <tr className='kyd-subhead'>
                      <td colSpan={showResource ? 3 : 2}>
                        <SeverityTag severity={g.items[0].severity} /> <strong style={{ marginLeft: 6 }}>{g.key}</strong>
                        {g.items[0].category && <span className='kyd-muted'> · {g.items[0].category}</span>}
                        <span className='kyd-muted' style={{ float: 'right' }}>
                          {g.items.length} result{g.items.length === 1 ? '' : 's'}
                        </span>
                      </td>
                    </tr>
                  )}
                  {g.items.map((r) => (
                    <Row key={rowKey(r)} r={r} showResource={showResource} showPolicy={groupBy !== 'policy'} app={app} fix={r.result === 'pass' ? undefined : fixes.get(r.policy)} />
                  ))}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Frame>
  );
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div className='kyd kyd--panel'>
      <Styles />
      <DashboardStyles />
      {children}
    </div>
  );
}

const rowKey = (r: PolicyResult) => `${r.resource.kind}/${r.resource.namespace}/${r.resource.name}|${r.policy}|${r.rule}`;

function byPolicy(results: PolicyResult[]) {
  const map = new Map<string, PolicyResult[]>();
  results.forEach((r) => map.set(r.policy, [...(map.get(r.policy) || []), r]));
  return [...map.entries()].map(([key, items]) => ({ key, items }));
}

function Row(props: { r: PolicyResult; showResource: boolean; showPolicy: boolean; app?: Application; fix?: PolicyInfo }) {
  const { r, showResource, showPolicy, app, fix } = props;
  const [expanded, setExpanded] = React.useState(false);
  const [showFix, setShowFix] = React.useState(false);
  const long = (r.message || '').length > LONG_MESSAGE || (r.message || '').split('\n').length > 2;
  return (
    <tr>
      <td>
        <Badge result={r.result} />
      </td>
      {showResource && (
        <td>
          {app ? (
            <a className='kyd-link' href={resourceLink(app, r.resource)} title='Open the resource in Argo CD'>
              {r.resource.name}
            </a>
          ) : (
            <div>{r.resource.name}</div>
          )}
          <div className='kyd-muted'>
            {r.resource.kind}
            {r.resource.namespace ? ` · ${r.resource.namespace}` : ''}
          </div>
        </td>
      )}
      {showPolicy && (
        <td>
          <div style={{ fontWeight: 500 }}>{r.policy}</div>
          <div className='kyd-muted' style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            {r.severity && <SeverityTag severity={r.severity} />}
            {r.rule && <span>{r.rule}</span>}
          </div>
        </td>
      )}
      <td>
        {r.message ? (
          <div
            className={'kyd-msg' + (long && !expanded ? ' kyd-msg--clamp' : '') + (long ? ' kyd-msg--toggle' : '')}
            onClick={long ? () => setExpanded(!expanded) : undefined}
            title={long ? (expanded ? 'Click to collapse' : 'Click to show the whole message') : undefined}>
            {r.message}
          </div>
        ) : (
          <span className='kyd-muted'>—</span>
        )}
        {r.exceptions && r.exceptions.length > 0 && (
          <div className='kyd-muted' style={{ marginTop: 4 }}>
            <i className='fa fa-user-shield' /> exempted by {r.exceptions.join(', ')}
          </div>
        )}
        {!showPolicy && r.rule && <div className='kyd-muted'>{r.rule}</div>}
        {fix && (
          <>
            <button className='kyd-fix-toggle' onClick={() => setShowFix(!showFix)}>
              <i className='fa fa-wrench' /> {showFix ? 'hide fix' : 'how to fix'}
            </button>
            {showFix && <Remediation text={fix.remediation} url={fix.remediationUrl} compact />}
          </>
        )}
      </td>
    </tr>
  );
}

function Chip(props: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button className={'kyd-chip' + (props.active ? ' kyd-chip--on' : '')} onClick={props.onClick}>
      {props.children}
    </button>
  );
}
