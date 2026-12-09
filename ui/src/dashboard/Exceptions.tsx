import * as React from 'react';
import { resourceLink } from '../api';
import { ExceptionInfo } from '../types';
import { Fleet, exceptionKey } from './model';

const DAY = 86_400_000;

export function ExpiryTag({ expiresAt }: { expiresAt?: string }) {
  if (!expiresAt) return <span className='kyd-tag'>no expiry</span>;
  const ms = new Date(expiresAt).getTime() - Date.now();
  const days = Math.ceil(ms / DAY);
  const [label, color] =
    ms <= 0 ? ['expired', '#E96D76'] : days <= 14 ? [`expires in ${days}d`, '#F4C030'] : [`expires in ${days}d`, undefined];
  return (
    <span className='kyd-tag' style={color ? { color, borderColor: color } : undefined} title={new Date(expiresAt).toLocaleString()}>
      <i className='fa fa-hourglass-half' /> {label}
    </span>
  );
}

const KNOWN_PROPS = ['reason', 'ticket', 'approved-by'];

// PolicyExceptions of the cluster, with the resources each one exempts (from
// the policy reports' skip results).
export function Exceptions(props: {
  exceptions: ExceptionInfo[];
  fleet: Fleet;
  embedded: boolean;
  openPolicy: (name: string) => void;
  q: string;
  multiCluster: boolean; // label each exception with its cluster
}) {
  const { fleet, embedded, openPolicy, multiCluster } = props;
  const q = props.q.trim().toLowerCase();
  const list = props.exceptions.filter(
    (e) =>
      !q ||
      [e.name, e.namespace, e.cluster, ...e.policies.map((p) => p.name), ...Object.values(e.properties || {})].some((s) => s && s.toLowerCase().includes(q)),
  );
  // In the application view, show only exceptions that exempt something in it.
  const shown = embedded ? list.filter((e) => (fleet.exempted.get(exceptionKey(e.cluster, e.name)) || []).length > 0) : list;

  if (shown.length === 0) {
    return (
      <div className='kyd-card kyd-empty'>
        <i className='fa fa-user-shield' />
        {embedded ? 'No exception applies to this application.' : 'No PolicyExceptions found.'}
        <div style={{ marginTop: 6, fontSize: 12 }}>
          Kyverno ignores exceptions unless they are enabled (Helm: <code>features.policyExceptions.enabled=true</code>).
        </div>
      </div>
    );
  }

  return (
    <div>
      {shown.map((e) => {
        const exempted = fleet.exempted.get(exceptionKey(e.cluster, e.name)) || [];
        const extra = Object.entries(e.properties || {}).filter(([k]) => !KNOWN_PROPS.includes(k));
        return (
          <div key={`${e.cluster}/${e.namespace}/${e.name}`} className='kyd-card kyd-exc'>
            <div className='kyd-exc__head'>
              <i className='fa fa-user-shield' style={{ color: '#0DADEA' }} />
              <strong style={{ fontSize: 14 }}>{e.name}</strong>
              <span className='kyd-muted'>{e.namespace}</span>
              {multiCluster && e.cluster && (
                <span className='kyd-tag' title='Cluster'>
                  <i className='fa fa-server' /> {e.cluster}
                </span>
              )}
              {e.legacy && <span className='kyd-tag'>legacy</span>}
              <span style={{ flex: 1 }} />
              <span className='kyd-tag' title='How exempted resources appear in policy reports'>
                reported as {e.reportResult || 'skip'}
              </span>
              <ExpiryTag expiresAt={e.expiresAt} />
            </div>

            <div style={{ marginTop: 10, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className='kyd-muted'>Exempts from</span>
              {e.policies.map((p) => (
                <span key={p.name} className='kyd-tag kyd-link' style={{ fontWeight: 500 }} onClick={() => openPolicy(p.name)}>
                  {p.name}
                  {p.rules && p.rules.length > 0 ? ` (${p.rules.join(', ')})` : ''}
                </span>
              ))}
            </div>

            <div className='kyd-exc__grid'>
              <div>
                <h5 className='kyd-h5'>Why</h5>
                <dl className='kyd-kv'>
                  <dt>Reason</dt>
                  <dd>{e.properties?.reason || <span className='kyd-muted'>not given (add properties.reason)</span>}</dd>
                  <dt>Ticket</dt>
                  <dd>{e.properties?.ticket || <span className='kyd-muted'>—</span>}</dd>
                  <dt>Approved by</dt>
                  <dd>{e.properties?.['approved-by'] || <span className='kyd-muted'>—</span>}</dd>
                  {extra.map(([k, v]) => (
                    <React.Fragment key={k}>
                      <dt>{k}</dt>
                      <dd>{v}</dd>
                    </React.Fragment>
                  ))}
                  {e.images && e.images.length > 0 && (
                    <>
                      <dt>Images</dt>
                      <dd>{e.images.join(', ')}</dd>
                    </>
                  )}
                </dl>
                {e.conditions.length > 0 && (
                  <>
                    <h5 className='kyd-h5' style={{ marginTop: 14 }}>
                      Applies when
                    </h5>
                    {e.conditions.map((c, i) => (
                      <div key={i} style={{ marginBottom: 6 }}>
                        {c.name && <span className='kyd-muted'>{c.name}</span>}
                        <pre className='kyd-code-block' style={{ marginTop: 2 }}>
                          {c.expression}
                        </pre>
                      </div>
                    ))}
                  </>
                )}
              </div>
              <div>
                <h5 className='kyd-h5'>Exempted resources ({exempted.length})</h5>
                {exempted.length === 0 ? (
                  <div className='kyd-muted'>Nothing in the selected applications is exempted by this exception.</div>
                ) : (
                  <div className='kyd-card'>
                    {exempted.map((v, i) => (
                      <div key={i} className='kyd-list-row'>
                        <i className='fa fa-cube kyd-muted' />
                        <div style={{ flex: 1 }}>
                          <a className='kyd-link' href={resourceLink(v.app, v.resource)}>
                            {v.resource.kind}/{v.resource.name}
                          </a>
                          <div className='kyd-muted'>
                            {embedded ? '' : `${v.app.metadata.name} · `}
                            {v.resource.namespace}
                          </div>
                        </div>
                        <span className='kyd-muted'>{v.policy}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
