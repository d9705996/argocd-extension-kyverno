import * as React from 'react';
import { resourceLink } from '../api';
import { Badge } from '../components';
import { ExceptionInfo, PolicyInfo } from '../types';
import { ExpiryTag } from './Exceptions';
import { appLink } from './Health';
import { Fleet, PolicyStat, Violation, appKey, compliance, emptySummary, enforceReadiness, exceptionKey, violations } from './model';
import { ComplianceCell, ModeTags, ReadinessTag, ReadyTag, Remediation, SeverityTag } from './viz';
import { toYAML } from './yaml';

const MAX_ROWS = 100;

// Side panel with everything about one policy: what it checks and how it is
// enforced, where it is violated, and which exceptions apply.
export function PolicyDrawer(props: {
  name: string;
  policies: PolicyInfo[]; // its definition on each cluster in view (empty if not readable)
  stat?: PolicyStat; // results for the current filter selection
  exceptions: ExceptionInfo[];
  fleet: Fleet;
  embedded: boolean;
  onClose: () => void;
}) {
  const { name, policies, stat, exceptions, fleet, embedded, onClose } = props;
  // Show the definition from the first cluster; list where else it exists.
  const p: PolicyInfo | undefined = policies[0];
  const onClusters = [...new Set(policies.map((x) => x.cluster || ''))].filter(Boolean);
  const resultClusters = stat ? [...stat.clusters.entries()].sort(([a], [b]) => a.localeCompare(b)) : [];
  const multi = !embedded && new Set([...onClusters, ...resultClusters.map(([c]) => c)]).size > 1;
  const [showYAML, setShowYAML] = React.useState(false);
  const [copied, setCopied] = React.useState(false);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const summary = stat?.summary || emptySummary();
  const related = exceptions.filter((e) => e.policies.some((r) => r.name === name));
  const skipped = related.flatMap((e) => fleet.exempted.get(exceptionKey(e.cluster, e.name)) || []).filter((v) => v.policy === name);
  const yaml = p ? toYAML({ apiVersion: p.apiVersion, kind: p.kind, metadata: { name: p.name, ...(p.namespace ? { namespace: p.namespace } : {}) }, spec: p.spec }) : '';
  const severity = p?.severity || stat?.severity;
  // Readiness of the definition shown (one cluster), from that cluster's results.
  const readiness = p ? enforceReadiness(p.actions, (p.cluster && stat?.clusters.get(p.cluster)) || summary, p.cluster, stat?.violations || []) : undefined;
  const blockers = (stat?.violations || []).filter((v) => (v.result === 'fail' || v.result === 'error') && (!p?.cluster || v.cluster === p.cluster));
  const category = p?.category || stat?.category;

  return (
    <>
      <div className='kyd-drawer__backdrop' onClick={onClose} />
      <aside className='kyd-drawer' role='dialog' aria-label={`Policy ${name}`}>
        <div className='kyd-drawer__head'>
          <button className='kyd-drawer__close' onClick={onClose} title='Close (Esc)'>
            <i className='fa fa-times' />
          </button>
          <div className='kyd-muted'>{p ? `${p.kind}${p.legacy ? ' (legacy)' : ''}` : 'Policy'}</div>
          <h3 className='kyd-drawer__title'>{p?.title || name}</h3>
          {p?.title && <div className='kyd-muted' style={{ fontFamily: 'Menlo, Consolas, monospace' }}>{p.namespace ? `${p.namespace}/` : ''}{name}</div>}
          <div className='kyd-tags'>
            {p && <ModeTags actions={p.actions} />}
            <SeverityTag severity={severity} />
            {category && <span className='kyd-tag'>{category}</span>}
            {p && <ReadyTag ready={p.ready} status={p.status} />}
            {!embedded &&
              onClusters.map((c) => (
                <span key={c} className='kyd-tag' title='Installed on this cluster'>
                  <i className='fa fa-server' /> {c}
                </span>
              ))}
          </div>
        </div>

        <div className='kyd-drawer__body'>
          <section className='kyd-stats'>
            <Stat label='Violations' value={violations(summary)} color={violations(summary) ? '#E96D76' : undefined} />
            <Stat label='Passing' value={summary.pass} />
            <Stat label='Exempted' value={summary.skip} />
            <div className='kyd-card kyd-stat'>
              <div className='kyd-muted'>Compliance</div>
              <div style={{ marginTop: 8 }}>{compliance(summary) === null ? <span className='kyd-muted'>no results</span> : <ComplianceCell summary={summary} />}</div>
            </div>
          </section>

          {readiness && (readiness.state === 'ready' || readiness.state === 'blocked' || readiness.state === 'no-data') && (
            <section>
              <h5 className='kyd-h5' style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                Switching to Enforce
                {multi && p?.cluster && <span className='kyd-tag'>{p.cluster}</span>}
                <ReadinessTag readiness={readiness} />
              </h5>
              {readiness.state === 'ready' ? (
                <div className='kyd-muted'>
                  Every evaluated resource passes or is exempted: setting <code>validationActions: [Deny]</code> would not reject anything that runs today.
                </div>
              ) : readiness.state === 'no-data' ? (
                <div className='kyd-muted'>No results yet for this selection, so the impact can't be estimated.</div>
              ) : (
                <EnforceImpact blockers={blockers} embedded={embedded} />
              )}
            </section>
          )}

          {multi && resultClusters.length > 0 && (
            <section>
              <h5 className='kyd-h5'>By cluster</h5>
              <div className='kyd-card'>
                {resultClusters.map(([c, s]) => (
                  <div key={c} className='kyd-list-row'>
                    <i className='fa fa-server kyd-muted' />
                    <strong style={{ flex: 1 }}>{c}</strong>
                    <span className='kyd-muted'>
                      {violations(s)} violation{violations(s) === 1 ? '' : 's'} · {s.pass} passing
                    </span>
                    <ComplianceCell summary={s} />
                  </div>
                ))}
              </div>
            </section>
          )}

          <section>
            <h5 className='kyd-h5'>What it checks</h5>
            {p?.description ? (
              <p style={{ margin: 0, lineHeight: 1.55 }}>{p.description}</p>
            ) : (
              <p className='kyd-muted' style={{ margin: 0 }}>
                No description. Add the <code>policies.kyverno.io/description</code> annotation to the policy to explain it here.
              </p>
            )}
            {!p && (
              <p className='kyd-muted' style={{ marginTop: 8 }}>
                This policy only appears in reports: its definition could not be read (another cluster, or not visible to the backend).
              </p>
            )}
          </section>

          {p && (
            <section>
              {p.remediation || p.remediationUrl ? (
                <Remediation text={p.remediation} url={p.remediationUrl} />
              ) : (
                <div className='kyd-muted'>
                  <i className='fa fa-wrench' /> No fix documented. Add the <code>policies.kyverno.io/remediation</code> (and optionally{' '}
                  <code>policies.kyverno.io/remediation-url</code>) annotation to show one here and next to every violation.
                </div>
              )}
            </section>
          )}

          {p && (
            <section>
              <h5 className='kyd-h5'>Applies to</h5>
              <dl className='kyd-kv'>
                <dt>Resources</dt>
                <dd>{p.resources.length ? p.resources.join(', ') : '—'}</dd>
                {p.autogen && p.autogen.length > 0 && (
                  <>
                    <dt>Also (autogen)</dt>
                    <dd>{p.autogen.join(', ')}</dd>
                  </>
                )}
                {p.operations && p.operations.length > 0 && (
                  <>
                    <dt>Operations</dt>
                    <dd>{p.operations.join(', ')}</dd>
                  </>
                )}
                <dt>Background scan</dt>
                <dd>{p.background === false ? 'off (admission only)' : 'on'}</dd>
                {p.created && (
                  <>
                    <dt>Created</dt>
                    <dd>{new Date(p.created).toLocaleString()}</dd>
                  </>
                )}
              </dl>
            </section>
          )}

          {p && p.rules.length > 0 && (
            <section>
              <h5 className='kyd-h5'>Rules ({p.rules.length})</h5>
              {p.rules.map((r, i) => (
                <div key={i} className='kyd-card kyd-rule'>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
                    {r.name && <strong>{r.name}</strong>}
                    {r.message && <span>{r.message}</span>}
                  </div>
                  {r.expression && <pre className='kyd-code-block'>{r.expression}</pre>}
                </div>
              ))}
            </section>
          )}

          <section>
            <h5 className='kyd-h5'>Violations ({stat?.violations.length || 0})</h5>
            {!stat || stat.violations.length === 0 ? (
              <div className='kyd-muted'>No violations for the current selection.</div>
            ) : (
              <div className='kyd-card'>
                {stat.violations.slice(0, MAX_ROWS).map((v, i) => (
                  <div key={i} className='kyd-list-row'>
                    <Badge result={v.result} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <a className='kyd-link' href={resourceLink(v.app, v.resource)} title='Open the resource in Argo CD'>
                        {v.resource.kind}/{v.resource.name}
                      </a>
                      <div className='kyd-muted'>
                        {!embedded && (
                          <>
                            <a className='kyd-link' style={{ fontWeight: 400 }} href={appLink(v.app.metadata.namespace, v.app.metadata.name)}>
                              {v.app.metadata.name}
                            </a>
                            {' · '}
                          </>
                        )}
                        {v.resource.namespace || 'cluster scoped'}
                        {multi ? ` · ${v.cluster}` : ''}
                      </div>
                    </div>
                    <div className='kyd-muted' style={{ flex: 1.4, whiteSpace: 'pre-wrap' }}>{v.message}</div>
                  </div>
                ))}
                {stat.violations.length > MAX_ROWS && <div className='kyd-list-row kyd-muted'>… and {stat.violations.length - MAX_ROWS} more</div>}
              </div>
            )}
          </section>

          <section>
            <h5 className='kyd-h5'>Exceptions ({related.length})</h5>
            {related.length === 0 ? (
              <div className='kyd-muted'>No PolicyException refers to this policy.</div>
            ) : (
              <div className='kyd-card'>
                {related.map((e) => (
                  <div key={`${e.cluster}/${e.namespace}/${e.name}`} className='kyd-list-row'>
                    <i className='fa fa-user-shield kyd-muted' />
                    <div style={{ flex: 1 }}>
                      <strong>
                        {e.namespace}/{e.name}
                      </strong>
                      {multi && e.cluster && <span className='kyd-muted'> · {e.cluster}</span>}
                      <div className='kyd-muted'>{e.properties?.reason || 'no reason given'}</div>
                    </div>
                    {e.properties?.ticket && <span className='kyd-tag'>{e.properties.ticket}</span>}
                    <ExpiryTag expiresAt={e.expiresAt} />
                  </div>
                ))}
                {skipped.length > 0 && (
                  <div className='kyd-list-row kyd-muted'>
                    Exempted here: {skipped.map((v) => `${v.resource.kind}/${v.resource.name}`).filter((v, i, a) => a.indexOf(v) === i).join(', ')}
                  </div>
                )}
              </div>
            )}
          </section>

          {p && (
            <section>
              <h5 className='kyd-h5' style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                Definition
                <button className='kyd-btn kyd-btn--link' style={{ height: 'auto', fontSize: 12 }} onClick={() => setShowYAML(!showYAML)}>
                  {showYAML ? 'hide' : 'show YAML'}
                </button>
                {showYAML && (
                  <button
                    className='kyd-btn kyd-btn--link'
                    style={{ height: 'auto', fontSize: 12 }}
                    onClick={() => navigator.clipboard?.writeText(yaml).then(() => (setCopied(true), window.setTimeout(() => setCopied(false), 1500)))}>
                    <i className={`fa ${copied ? 'fa-check' : 'fa-copy'}`} /> {copied ? 'copied' : 'copy'}
                  </button>
                )}
              </h5>
              {showYAML && <pre className='kyd-code-block'>{yaml}</pre>}
            </section>
          )}
        </div>
      </aside>
    </>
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

// Applications whose next change (sync) would be rejected in Enforce mode.
function EnforceImpact({ blockers, embedded }: { blockers: Violation[]; embedded: boolean }) {
  const byApp = new Map<string, Violation[]>();
  blockers.forEach((v) => byApp.set(appKey(v.app), [...(byApp.get(appKey(v.app)) || []), v]));
  const apps = [...byApp.values()].sort((a, b) => b.length - a.length);
  return (
    <>
      <div className='kyd-muted' style={{ marginBottom: 8 }}>
        Running resources are not evicted, but their next create or update is rejected: the next sync that changes them fails until
        they are fixed or exempted.
      </div>
      <div className='kyd-card'>
        {apps.slice(0, 20).map((list) => {
          const a = list[0].app;
          const kinds = [...new Set(list.map((v) => `${v.resource.kind}/${v.resource.name}`))];
          return (
            <div key={appKey(a)} className='kyd-list-row'>
              <i className='fa fa-th-large kyd-muted' />
              <div style={{ flex: 1, minWidth: 0 }}>
                {embedded ? (
                  <strong>{a.metadata.name}</strong>
                ) : (
                  <a className='kyd-link' href={appLink(a.metadata.namespace, a.metadata.name)}>
                    {a.metadata.name}
                  </a>
                )}
                <div className='kyd-muted' style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={kinds.join(', ')}>
                  {kinds.slice(0, 4).join(', ')}
                  {kinds.length > 4 ? ` +${kinds.length - 4}` : ''}
                </div>
              </div>
              <span className='kyd-tab__count'>{list.length}</span>
            </div>
          );
        })}
        {apps.length > 20 && <div className='kyd-list-row kyd-muted'>… and {apps.length - 20} more applications</div>}
      </div>
    </>
  );
}
