import * as React from 'react';
import { evaluateManifests, fetchManifests, resourceLink } from '../api';
import { Badge } from '../components';
import { Application, EvalResult, EvaluateResponse, PolicyInfo } from '../types';
import { isViolation, severityRank } from './model';
import { ModeTags, Remediation, SeverityTag, UpdatedAgo } from './viz';

type Effect = 'blocks' | 'new' | 'existing' | 'exempted' | 'pass';

interface Row extends EvalResult {
  effect: Effect;
  willApply: boolean; // out of sync or missing: the next sync applies it
}

const EFFECT: Record<Effect, { label: string; color: string; icon: string; title: string; rank: number }> = {
  blocks: { label: 'Blocks sync', color: '#E96D76', icon: 'fa-ban', title: 'Fails an Enforce policy and the sync applies it: the API server rejects it', rank: 0 },
  new: { label: 'New violation', color: '#F4C030', icon: 'fa-plus-circle', title: 'Not a violation today; would be after the sync (Audit / Warn: allowed, but reported)', rank: 1 },
  existing: { label: 'Already failing', color: '#8FA4B1', icon: 'fa-history', title: 'Fails today too', rank: 2 },
  exempted: { label: 'Exempted', color: '#0DADEA', icon: 'fa-user-shield', title: 'A PolicyException applies', rank: 3 },
  pass: { label: 'Pass', color: '#18BE94', icon: 'fa-check', title: 'Passes', rank: 4 },
};

const key = (group: string | undefined, kind: string, ns: string | undefined, name: string) => `${group || ''}/${kind}/${ns || ''}/${name}`;

// Pre-sync check: what the application's desired state (what Argo CD would
// apply) means for the cluster's policies, before syncing.
export function PreSync({ app, fixes }: { app: Application; fixes: Map<string, PolicyInfo> }) {
  const [state, setState] = React.useState<{ data?: EvaluateResponse; error?: Error; loading: boolean; at?: Date }>({ loading: true });
  const [tick, setTick] = React.useState(0);
  const [showAll, setShowAll] = React.useState(false);
  const [openFix, setOpenFix] = React.useState<Set<number>>(new Set());

  React.useEffect(() => {
    let cancelled = false;
    setState((s) => ({ ...s, loading: true, error: undefined }));
    fetchManifests(app)
      .then((m) => evaluateManifests(app, m))
      .then(
        (data) => !cancelled && setState({ data, loading: false, at: new Date() }),
        (error) => !cancelled && setState((s) => ({ ...s, error, loading: false })),
      );
    return () => {
      cancelled = true;
    };
    // Re-run when the app's revision / sync state changes, or on demand.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app.metadata.namespace, app.metadata.name, tick]);

  const syncStatus = new Map((app.status?.resources || []).map((r) => [key(r.group, r.kind, r.namespace, r.name), r.status]));
  const rows: Row[] = (state.data?.results || []).map((r) => {
    const status = syncStatus.get(key(r.resource.group, r.resource.kind, r.resource.namespace, r.resource.name));
    const willApply = status !== 'Synced';
    const violation = isViolation(r.result);
    const effect: Effect =
      r.result === 'skip' ? 'exempted' : !violation ? 'pass' : (r.actions || []).includes('Deny') && willApply ? 'blocks' : r.new ? 'new' : 'existing';
    return { ...r, effect, willApply };
  });
  rows.sort(
    (a, b) =>
      EFFECT[a.effect].rank - EFFECT[b.effect].rank ||
      severityRank(a.severity) - severityRank(b.severity) ||
      `${a.resource.kind}/${a.resource.name}`.localeCompare(`${b.resource.kind}/${b.resource.name}`),
  );
  const count = (e: Effect) => rows.filter((r) => r.effect === e).length;
  const blocks = count('blocks');
  const fresh = count('new');
  const existing = count('existing');
  const visible = showAll ? rows : rows.filter((r) => r.effect !== 'pass');
  const outOfSync = (app.status?.resources || []).filter((r) => r.status && r.status !== 'Synced').length;

  return (
    <div>
      <div className='kyd-toolbar'>
        <span className='kyd-muted'>
          Checks the desired state Argo CD would apply against the validating policies of the application's cluster
          {state.data ? (
            <>
              {' '}
              (<strong>{state.data.cluster}</strong>)
            </>
          ) : null}
          , before you sync.
        </span>
        <span style={{ flex: 1 }} />
        <UpdatedAgo date={state.at} />
        <button className='kyd-btn' onClick={() => setTick((t) => t + 1)} disabled={state.loading}>
          <i className={`fa fa-redo ${state.loading ? 'fa-spin' : ''}`} /> Re-run
        </button>
      </div>

      {state.error && <div className='kyd-error'>Pre-sync check failed: {state.error.message}</div>}

      {state.loading && !state.data ? (
        <div className='kyd-card kyd-empty'>
          <i className='fa fa-circle-notch fa-spin' />
          Rendering manifests and evaluating policies…
        </div>
      ) : state.data ? (
        <>
          <Verdict blocks={blocks} fresh={fresh} existing={existing} policies={state.data.policies} />

          <div className='kyd-presync-stats'>
            <Stat label='Resources checked' value={state.data.resources} />
            <Stat label='Out of sync' value={outOfSync} />
            <Stat label='Policies' value={state.data.policies} />
            <Stat label='Blocks sync' value={blocks} color={blocks ? EFFECT.blocks.color : undefined} />
            <Stat label='New violations' value={fresh} color={fresh ? '#d9a514' : undefined} />
            <Stat label='Already failing' value={existing} />
          </div>

          {rows.length > 0 && (
            <div className='kyd-toolbar'>
              <label className='kyd-switch'>
                <input type='checkbox' checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
                Show passing checks ({count('pass')})
              </label>
            </div>
          )}

          {visible.length > 0 && (
            <div className='kyd-card'>
              <table className='kyd-table'>
                <thead>
                  <tr>
                    <th style={{ width: 130 }}>Effect</th>
                    <th>Resource</th>
                    <th>Policy</th>
                    <th>Message</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((r, i) => {
                    const e = EFFECT[r.effect];
                    const fix = r.effect !== 'pass' && r.effect !== 'exempted' ? fixes.get(r.policy) : undefined;
                    return (
                      <tr key={i}>
                        <td>
                          <span className='kyd-sev' style={{ color: e.color, textTransform: 'none' }} title={e.title}>
                            <i className={`fa ${e.icon}`} /> {e.label}
                          </span>
                          <div style={{ marginTop: 4 }}>
                            <Badge result={r.result} />
                          </div>
                        </td>
                        <td>
                          <a className='kyd-link' href={resourceLink(app, r.resource)} title='Open the resource in Argo CD'>
                            {r.resource.name}
                          </a>
                          <div className='kyd-muted'>
                            {r.resource.kind}
                            {r.resource.namespace ? ` · ${r.resource.namespace}` : ''}
                          </div>
                          {r.willApply && (
                            <span className='kyd-tag' style={{ marginTop: 4 }} title='The next sync applies this resource'>
                              out of sync
                            </span>
                          )}
                        </td>
                        <td>
                          <div style={{ fontWeight: 500 }}>{r.policy}</div>
                          <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 2, flexWrap: 'wrap' }}>
                            <SeverityTag severity={r.severity} />
                            <ModeTags actions={r.actions} />
                          </div>
                        </td>
                        <td>
                          <div className='kyd-msg'>{r.message || <span className='kyd-muted'>—</span>}</div>
                          {fix && (
                            <>
                              <button
                                className='kyd-fix-toggle'
                                onClick={() => {
                                  const next = new Set(openFix);
                                  next.has(i) ? next.delete(i) : next.add(i);
                                  setOpenFix(next);
                                }}>
                                <i className='fa fa-wrench' /> {openFix.has(i) ? 'hide fix' : 'how to fix'}
                              </button>
                              {openFix.has(i) && <Remediation text={fix.remediation} url={fix.remediationUrl} compact />}
                            </>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <div className='kyd-muted' style={{ marginTop: 12 }}>
            <i className='fa fa-info-circle' /> Evaluated offline with the Kyverno CLI: ValidatingPolicy and NamespacedValidatingPolicy, with the
            cluster's PolicyExceptions. Mutating policies (which run before validation at admission), namespace selectors and policies that
            call the API server or registries are not evaluated.
            {state.data.skipped.length > 0 && ` Not checked: ${state.data.skipped.join(', ')}.`}
          </div>
        </>
      ) : null}
    </div>
  );
}

function Verdict({ blocks, fresh, existing, policies }: { blocks: number; fresh: number; existing: number; policies: number }) {
  const [cls, icon, title, text] =
    policies === 0
      ? ['kyd-verdict--neutral', 'fa-question-circle', 'No validating policies', 'The cluster has no ValidatingPolicy to check against.']
      : blocks > 0
      ? [
          'kyd-verdict--block',
          'fa-ban',
          `Sync would be rejected`,
          `${blocks} check${blocks === 1 ? '' : 's'} fail an Enforce policy on resources the sync applies. Fix them or add a PolicyException first.`,
        ]
      : fresh > 0
      ? [
          'kyd-verdict--warn',
          'fa-exclamation-triangle',
          'Sync passes admission, with new violations',
          `${fresh} new violation${fresh === 1 ? '' : 's'} of Audit / Warn policies would appear in the reports.`,
        ]
      : existing > 0
      ? ['kyd-verdict--ok', 'fa-check-circle', 'No new violations', `The sync adds no violations. ${existing} check${existing === 1 ? ' is' : 's are'} already failing today.`]
      : ['kyd-verdict--ok', 'fa-check-circle', 'Compliant', 'The desired state passes every validating policy.'];
  return (
    <div className={'kyd-verdict ' + cls}>
      <i className={`fa ${icon}`} />
      <div>
        <div className='kyd-verdict__title'>{title}</div>
        <div>{text}</div>
      </div>
    </div>
  );
}

function Stat({ label, value, color }: { label: string; value: number; color?: string }) {
  return (
    <div className='kyd-card kyd-stat'>
      <div className='kyd-muted'>{label}</div>
      <div className='kyd-stat__value' style={{ color }}>
        {value}
      </div>
    </div>
  );
}
