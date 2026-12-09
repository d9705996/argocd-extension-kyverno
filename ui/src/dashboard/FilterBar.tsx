import * as React from 'react';
import { Filters, Option, activeCount, noFilters } from './filters';

type Dim = 'cluster' | 'project' | 'app' | 'namespace' | 'kind' | 'severity';

const LABELS: Record<Dim, [string, string]> = {
  cluster: ['Cluster', 'All clusters'],
  project: ['Project', 'All projects'],
  app: ['Application', 'All applications'],
  namespace: ['Namespace', 'All namespaces'],
  kind: ['Kind', 'All kinds'],
  severity: ['Severity', 'All severities'],
};

export function FilterBar(props: {
  filters: Filters;
  onChange: (f: Filters) => void;
  options: Partial<Record<Dim, Option[]>>;
  dims: Dim[];
}) {
  const { filters, onChange } = props;
  const set = (k: keyof Filters, v: string) => onChange({ ...filters, [k]: v });
  // Debounce typing in the search box. The timer reads the latest filters, so
  // a dropdown changed while it is pending is not reverted.
  const latest = React.useRef(filters);
  latest.current = filters;
  const [q, setQ] = React.useState(filters.q);
  React.useEffect(() => setQ(filters.q), [filters.q]);
  React.useEffect(() => {
    if (q === filters.q) return;
    const t = window.setTimeout(() => onChange({ ...latest.current, q }), 200);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const active = activeCount(filters);

  return (
    <div className='kyd-card kyd-filterbar'>
      {props.dims.map((d) => {
        const opts = props.options[d] || [];
        const value = filters[d];
        // Keep a selected value visible even if it has no data right now.
        const all = value && !opts.some((o) => o.value === value) ? [{ value, label: value.split('/').pop() || value }, ...opts] : opts;
        return (
          <label key={d} className='kyd-field'>
            <span className='kyd-field__label'>{LABELS[d][0]}</span>
            <select className={'kyd-control' + (value ? ' kyd-control--active' : '')} value={value} onChange={(e) => set(d, e.target.value)}>
              <option value=''>{LABELS[d][1]}</option>
              {all.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                  {o.count !== undefined ? ` (${o.count})` : ''}
                </option>
              ))}
            </select>
          </label>
        );
      })}
      <label className='kyd-field kyd-field--grow'>
        <span className='kyd-field__label'>Search</span>
        <span className='kyd-search'>
          <i className='fa fa-search' />
          <input
            className={'kyd-control' + (filters.q ? ' kyd-control--active' : '')}
            placeholder='Policy, resource, message…'
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </span>
      </label>
      <button className='kyd-btn kyd-btn--link' onClick={() => onChange(noFilters())} disabled={active === 0}>
        <i className='fa fa-times' /> Clear{active ? ` (${active})` : ''}
      </button>
    </div>
  );
}
