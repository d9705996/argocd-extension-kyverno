import * as React from 'react';
import { COLORS } from '../colors';
import { Outcome, Summary } from '../types';
import { compliance } from './model';

const SEGMENTS: Array<{ key: Outcome; label: string }> = [
  { key: 'pass', label: 'Pass' },
  { key: 'warn', label: 'Warn' },
  { key: 'error', label: 'Error' },
  { key: 'fail', label: 'Fail' },
];

export const formatPct = (v: number | null) => (v === null ? '—' : `${Math.floor(v * 1000) / 10}%`);
const compact = (n: number) => (n >= 10_000 ? `${(n / 1000).toFixed(1)}K` : n.toLocaleString());

// Compliance carries status: good >= 90%, warning >= 70%, otherwise critical.
export function complianceColor(v: number | null): string {
  if (v === null) return COLORS.skip;
  if (v >= 0.9) return COLORS.pass;
  if (v >= 0.7) return COLORS.warn;
  return COLORS.fail;
}

const SEVERITY_COLORS: Record<string, string> = { critical: '#C9404A', high: '#E96D76', medium: '#F4C030', low: '#8FA4B1', info: '#8FA4B1' };

export function SeverityTag({ severity }: { severity?: string }) {
  if (!severity) return <span className='kyd-muted'>—</span>;
  return (
    <span className='kyd-sev'>
      <span className='kyd-dot' style={{ background: SEVERITY_COLORS[severity] || '#8FA4B1' }} />
      {severity}
    </span>
  );
}

export function HeroKpi({ value, detail }: { value: number | null; detail: string }) {
  return (
    <div className='kyd-card kyd-kpi'>
      <div className='kyd-kpi__label'>Policy compliance</div>
      <div className='kyd-hero__value'>
        <span className='kyd-dot' style={{ width: 12, height: 12, background: complianceColor(value) }} />
        {formatPct(value)}
      </div>
      <Meter value={value} />
      <div className='kyd-kpi__detail'>{detail}</div>
    </div>
  );
}

export function Kpi(props: { label: string; value: number; of?: number; detail?: string; icon?: string; color?: string }) {
  return (
    <div className='kyd-card kyd-kpi'>
      <div className='kyd-kpi__label'>
        {props.icon && <i className={`fa ${props.icon}`} style={{ color: props.color }} />}
        {props.label}
      </div>
      <div className='kyd-kpi__value'>
        {compact(props.value)}
        {props.of !== undefined && <span className='kyd-kpi__of'> / {compact(props.of)}</span>}
      </div>
      {props.detail && <div className='kyd-kpi__detail'>{props.detail}</div>}
    </div>
  );
}

// Meter: the fill carries the status, the track stays neutral.
export function Meter({ value }: { value: number | null }) {
  return (
    <div className='kyd-meter' title={formatPct(value)}>
      <div className='kyd-meter__fill' style={{ width: `${(value || 0) * 100}%`, background: complianceColor(value) }} />
    </div>
  );
}

// One whole split into pass / warn / error / fail, 2px gap between parts.
export function ResultBar({ summary }: { summary: Summary }) {
  const parts = SEGMENTS.filter((s) => summary[s.key] > 0);
  const total = parts.reduce((n, s) => n + summary[s.key], 0);
  if (total === 0) return <span className='kyd-muted'>no results</span>;
  return (
    <div className='kyd-bar' role='img' aria-label={parts.map((p) => `${summary[p.key]} ${p.label}`).join(', ')}>
      {parts.map((p) => (
        <div
          key={p.key}
          className='kyd-bar__seg'
          style={{ flexGrow: summary[p.key], background: COLORS[p.key] }}
          title={`${p.label}: ${summary[p.key]} of ${total} (${formatPct(summary[p.key] / total)})`}
        />
      ))}
    </div>
  );
}

export function Legend() {
  return (
    <span className='kyd-legend'>
      {SEGMENTS.map((s) => (
        <span key={s.key} className='kyd-legend__item'>
          <span className='kyd-legend__swatch' style={{ background: COLORS[s.key] }} />
          {s.label}
        </span>
      ))}
    </span>
  );
}

export function ComplianceCell({ summary }: { summary: Summary }) {
  const c = compliance(summary);
  return (
    <span className='kyd-compliance kyd-num'>
      <span style={{ width: 56 }}>
        <Meter value={c} />
      </span>
      <span style={{ minWidth: 44, textAlign: 'right' }}>{formatPct(c)}</span>
    </span>
  );
}

export interface HRow {
  key: string;
  name: React.ReactNode;
  sub?: React.ReactNode;
  value: number; // bar length, 0..max
  label: string; // shown at the bar end
  color: string;
  title?: string;
  onClick?: () => void;
}

// Horizontal bars with the value at the end of each bar.
export function HBarList({ rows, max }: { rows: HRow[]; max: number }) {
  return (
    <div className='kyd-hlist'>
      {rows.map((r) => (
        <div key={r.key} className={'kyd-hrow' + (r.onClick ? ' kyd-hrow--click' : '')} onClick={r.onClick} title={r.title}>
          <div className='kyd-hrow__name'>
            {r.name}
            {r.sub && <div className='kyd-hrow__sub'>{r.sub}</div>}
          </div>
          <div className='kyd-hrow__track'>
            <div className='kyd-hrow__fill' style={{ width: `${max > 0 ? (r.value / max) * 100 : 0}%`, background: r.color }} />
          </div>
          <div className='kyd-hrow__value'>{r.label}</div>
        </div>
      ))}
    </div>
  );
}

// Policy mode. Deny blocks the request at admission ("Enforce"); Audit only
// reports; Warn returns a warning to the client.
const MODE: Record<string, { label: string; color: string; icon: string; title: string }> = {
  Deny: { label: 'Enforce', color: '#E96D76', icon: 'fa-ban', title: 'Deny: violating requests are rejected at admission' },
  Audit: { label: 'Audit', color: '#0DADEA', icon: 'fa-eye', title: 'Audit: violations are only reported' },
  Warn: { label: 'Warn', color: '#F4C030', icon: 'fa-exclamation', title: 'Warn: the client gets a warning, the request is allowed' },
  Mutate: { label: 'Mutate', color: '#8FA4B1', icon: 'fa-magic', title: 'Changes matching resources' },
  Generate: { label: 'Generate', color: '#8FA4B1', icon: 'fa-plus-square', title: 'Creates resources' },
  Delete: { label: 'Cleanup', color: '#8FA4B1', icon: 'fa-trash', title: 'Deletes matching resources' },
  VerifyImages: { label: 'Verify images', color: '#8FA4B1', icon: 'fa-certificate', title: 'Verifies image signatures' },
};

export function ModeTags({ actions }: { actions?: string[] }) {
  if (!actions || actions.length === 0) return <span className='kyd-muted'>—</span>;
  return (
    <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap' }}>
      {actions.map((a) => {
        const m = MODE[a] || { label: a, color: '#8FA4B1', icon: 'fa-circle', title: a };
        return (
          <span key={a} className='kyd-mode' style={{ color: m.color, borderColor: m.color }} title={m.title}>
            <i className={`fa ${m.icon}`} /> {m.label}
          </span>
        );
      })}
    </span>
  );
}

export function ReadyTag({ ready, status }: { ready?: boolean; status?: string }) {
  if (ready === undefined) return <span className='kyd-muted'>—</span>;
  return (
    <span className='kyd-sev' title={status}>
      <i className={`fa ${ready ? 'fa-check-circle' : 'fa-times-circle'}`} style={{ color: ready ? '#18BE94' : '#E96D76' }} />
      {ready ? 'Ready' : 'Not ready'}
    </span>
  );
}

// Re-renders every `ms` so relative times stay current.
export function useNow(ms = 5000): number {
  const [now, setNow] = React.useState(Date.now());
  React.useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(t);
  }, [ms]);
  return now;
}

export function ago(date: Date, now: number): string {
  const s = Math.max(0, Math.round((now - date.getTime()) / 1000));
  if (s < 10) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ago` : date.toLocaleTimeString();
}

export function UpdatedAgo({ date }: { date?: Date }) {
  const now = useNow();
  if (!date) return null;
  return (
    <span className='kyd-muted' title={date.toLocaleString()}>
      updated {ago(date, now)}
    </span>
  );
}

const READINESS: Record<string, { label: (r: { blockers: number; apps: number }) => string; color: string; icon: string; title: string }> = {
  enforced: { label: () => 'Enforced', color: '#8FA4B1', icon: 'fa-ban', title: 'Already in Enforce mode' },
  ready: { label: () => 'Ready', color: '#18BE94', icon: 'fa-check-circle', title: 'Nothing fails this policy: switching to Enforce would not reject any current resource' },
  blocked: {
    label: (r) => `${r.blockers} blocker${r.blockers === 1 ? '' : 's'} · ${r.apps} app${r.apps === 1 ? '' : 's'}`,
    color: '#E96D76',
    icon: 'fa-exclamation-triangle',
    title: 'In Enforce mode these resources would be rejected at their next create / update (e.g. the next sync that changes them)',
  },
  'no-data': { label: () => 'No results yet', color: '#8FA4B1', icon: 'fa-question-circle', title: 'The policy has not evaluated any resource in this selection' },
};

export function ReadinessTag({ readiness }: { readiness: { state: string; blockers: number; apps: number } }) {
  const r = READINESS[readiness.state];
  if (!r) return <span className='kyd-muted'>—</span>;
  return (
    <span className='kyd-sev' style={{ color: r.color, textTransform: 'none' }} title={r.title}>
      <i className={`fa ${r.icon}`} />
      {r.label(readiness)}
    </span>
  );
}

// How to fix a violation of a policy, from its remediation annotations.
export function Remediation({ text, url, compact }: { text?: string; url?: string; compact?: boolean }) {
  const [copied, setCopied] = React.useState(false);
  if (!text && !url) return null;
  return (
    <div className={'kyd-fix' + (compact ? ' kyd-fix--compact' : '')}>
      <div className='kyd-fix__head'>
        <i className='fa fa-wrench' /> How to fix
        <span style={{ flex: 1 }} />
        {text && (
          <button
            className='kyd-btn kyd-btn--link'
            style={{ height: 'auto', fontSize: 12 }}
            onClick={(e) => {
              e.stopPropagation();
              navigator.clipboard?.writeText(text).then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1500);
              });
            }}>
            <i className={`fa ${copied ? 'fa-check' : 'fa-copy'}`} /> {copied ? 'copied' : 'copy'}
          </button>
        )}
        {url && (
          <a className='kyd-link' style={{ fontSize: 12 }} href={url} target='_blank' rel='noopener noreferrer' onClick={(e) => e.stopPropagation()}>
            docs <i className='fa fa-external-link-alt' />
          </a>
        )}
      </div>
      {text && <pre className='kyd-code-block'>{text}</pre>}
    </div>
  );
}
