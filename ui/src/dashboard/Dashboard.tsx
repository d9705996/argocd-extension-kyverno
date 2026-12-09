import * as React from 'react';
import { FleetState, useAppAsFleet, useFleet, useInventories } from '../api';
import { Styles } from '../components';
import { Application, PolicyInfo } from '../types';
import { FilterBar } from './FilterBar';
import { Filters, applyFilters, clusterResolver, filterOptions, filtersFromURL, filtersToURL, noFilters } from './filters';
import { Health } from './Health';
import { buildFleet, violations } from './model';
import { Exceptions } from './Exceptions';
import { Policies } from './Policies';
import { PolicyDrawer } from './PolicyDrawer';
import { PreSync } from './PreSync';
import { DashboardStyles } from './styles';
import { UpdatedAgo } from './viz';
import { Violations } from './Violations';

const AUTO_REFRESH_MS = 60_000;
const AUTO_REFRESH_KEY = 'kyverno-extension.auto-refresh';
function readAutoRefresh(): boolean {
  try {
    return window.localStorage.getItem(AUTO_REFRESH_KEY) !== '0';
  } catch {
    return true;
  }
}

type Tab = 'health' | 'violations' | 'policies' | 'exceptions' | 'presync';
const TABS: Tab[] = ['health', 'violations', 'policies', 'exceptions'];

function Dashboard({ state, embedded, app }: { state: FleetState; embedded: boolean; app?: Application }) {
  const params = new URLSearchParams(window.location.search);
  const [tab, setTab] = React.useState<Tab>(() => {
    const t = params.get('kyv-tab') as Tab;
    return !embedded && TABS.includes(t) ? t : 'health';
  });
  const [policy, setPolicy] = React.useState<string>(() => (embedded ? '' : params.get('kyv-policy') || ''));
  const [invTick, setInvTick] = React.useState(0);
  const [filters, setFilters] = React.useState<Filters>(() => (embedded ? noFilters() : filtersFromURL()));

  // The global page keeps filters and tab in the URL; the app view must not
  // touch it (Argo CD uses ?view=... there).
  React.useEffect(() => {
    if (embedded) return;
    filtersToURL(filters);
    const url = new URL(window.location.href);
    tab === 'health' ? url.searchParams.delete('kyv-tab') : url.searchParams.set('kyv-tab', tab);
    policy ? url.searchParams.set('kyv-policy', policy) : url.searchParams.delete('kyv-policy');
    window.history.replaceState(window.history.state, '', url.toString());
  }, [filters, tab, policy, embedded]);

  const clusterOf = React.useMemo(() => clusterResolver(state.clusters), [state.clusters]);
  const options = React.useMemo(() => filterOptions(state.entries, state.clusters, clusterOf), [state.entries, state.clusters, clusterOf]);
  const filtered = React.useMemo(() => applyFilters(state.entries, filters, clusterOf), [state.entries, filters, clusterOf]);
  const fleet = React.useMemo(() => buildFleet(filtered, clusterOf), [filtered, clusterOf]);

  // Policies and exceptions are per cluster: ask each cluster in view through
  // its first application (any application the user can read works).
  const probes = React.useMemo(() => {
    const seen = new Map<string, Application>();
    state.entries.forEach((e) => {
      const c = clusterOf(e.app);
      if (!seen.has(c)) seen.set(c, e.app);
    });
    return [...seen.entries()].map(([cluster, app]) => ({ cluster, app }));
  }, [state.entries, clusterOf]);
  const inventory = useInventories(probes, invTick);
  const inCluster = <T extends { cluster?: string }>(x: T) => !filters.cluster || x.cluster === filters.cluster;

  const setFilter = (k: keyof Filters, v: string) => setFilters({ ...filters, [k]: v });
  const openPolicy = (name: string) => setPolicy(name);
  const closePolicy = React.useCallback(() => setPolicy(''), []);
  const reload = () => {
    state.reload();
    setInvTick((t) => t + 1);
  };

  // The global page rescans periodically (the app view refreshes through
  // useReports). Previous results stay visible while it does.
  const [autoRefresh, setAutoRefreshState] = React.useState(() => readAutoRefresh());
  const setAutoRefresh = (on: boolean) => {
    setAutoRefreshState(on);
    try {
      window.localStorage.setItem(AUTO_REFRESH_KEY, on ? '1' : '0');
    } catch {
      // storage unavailable: the choice lasts for this page only
    }
  };
  const latest = React.useRef({ reload, loading: state.loading });
  latest.current = { reload, loading: state.loading };
  React.useEffect(() => {
    if (embedded || !autoRefresh) return;
    const t = window.setInterval(() => {
      if (!document.hidden && !latest.current.loading) latest.current.reload();
    }, AUTO_REFRESH_MS);
    return () => window.clearInterval(t);
  }, [embedded, autoRefresh]);
  const exceptions = inventory.exceptions.filter(inCluster);
  const policyCount = inventory.policies.filter(inCluster).length;
  // Documented fixes by policy name (the first cluster that documents one).
  const fixes = React.useMemo(() => {
    const m = new Map<string, PolicyInfo>();
    inventory.policies.forEach((p) => (p.remediation || p.remediationUrl) && !m.has(p.name) && m.set(p.name, p));
    return m;
  }, [inventory.policies]);

  const tabs: Array<{ id: Tab; label: string; icon: string; count?: number }> = [
    { id: 'health', label: 'Policy health', icon: 'fa-heartbeat' },
    { id: 'violations', label: 'Violations', icon: 'fa-exclamation-circle', count: violations(fleet.total) },
    { id: 'policies', label: 'Policies', icon: 'fa-gavel' },
    { id: 'exceptions', label: 'Exceptions', icon: 'fa-user-shield' },
    ...(app ? [{ id: 'presync' as Tab, label: 'Pre-sync check', icon: 'fa-vial' }] : []),
  ];

  return (
    <div className={embedded ? 'kyd kyd--embedded' : 'kyd'}>
      <Styles />
      <DashboardStyles />

      {!embedded && (
        <div className='kyd-head'>
          <h3 className='kyd-head__title'>
            <span className='kyd-head__icon'>
              <i className='fa fa-shield-alt' />
            </span>
            Kyverno policies
          </h3>
          <span className='kyd-head__meta'>
            {state.loading ? (
              `Scanning applications… ${state.done}/${state.total}`
            ) : (
              <>
                {state.total} application{state.total === 1 ? '' : 's'} · <UpdatedAgo date={state.updatedAt} />
              </>
            )}
          </span>
          <span style={{ flex: 1 }} />
          <label className='kyd-switch' title={`Rescan every ${AUTO_REFRESH_MS / 1000}s while this tab is visible`}>
            <input type='checkbox' checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} />
            Auto-refresh
          </label>
          <button className='kyd-btn' onClick={reload} disabled={state.loading}>
            <i className={`fa fa-redo ${state.loading ? 'fa-spin' : ''}`} /> Refresh
          </button>
        </div>
      )}
      {!embedded && state.loading && state.total > 0 && (
        <div className='kyd-progress'>
          <div className='kyd-progress__fill' style={{ width: `${(state.done / state.total) * 100}%` }} />
        </div>
      )}

      <FilterBar
        filters={filters}
        onChange={setFilters}
        options={options}
        dims={embedded ? ['namespace', 'kind', 'severity'] : ['cluster', 'project', 'app', 'namespace', 'kind', 'severity']}
      />

      <div className='kyd-tabs'>
        {tabs.map((t) => (
          <button key={t.id} className={'kyd-tab' + (tab === t.id ? ' kyd-tab--active' : '')} onClick={() => setTab(t.id)}>
            <i className={`fa ${t.icon}`} style={{ marginRight: 6 }} />
            {t.label}
            {t.count ? <span className='kyd-tab__count'>{t.count}</span> : null}
            {t.id === 'policies' && inventory.loaded ? <span className='kyd-tab__count kyd-tab__count--neutral'>{policyCount}</span> : null}
            {t.id === 'exceptions' && exceptions.length ? <span className='kyd-tab__count kyd-tab__count--neutral'>{exceptions.length}</span> : null}
          </button>
        ))}
      </div>

      {state.error && <div className='kyd-error'>Could not list applications: {state.error.message}</div>}
      {fleet.failedApps.length > 0 && (
        <div className='kyd-notice'>
          <i className='fa fa-exclamation-triangle' style={{ color: '#F4C030' }} />
          {fleet.failedApps.length} application{fleet.failedApps.length === 1 ? '' : 's'} could not be scanned:{' '}
          {fleet.failedApps
            .slice(0, 4)
            .map((a) => `${a.app.metadata.name} (${a.error})`)
            .join('; ')}
          {fleet.failedApps.length > 4 ? ' …' : ''}
        </div>
      )}

      {state.loading && fleet.scannedApps === 0 && !state.error ? (
        <div className='kyd-card kyd-empty'>
          <i className='fa fa-circle-notch fa-spin' />
          Loading policy reports…
        </div>
      ) : !state.loading && state.total === 0 && !state.error ? (
        <div className='kyd-card kyd-empty'>
          <i className='fa fa-th-large' />
          No applications visible to you.
        </div>
      ) : tab === 'health' ? (
        <Health fleet={fleet} embedded={embedded} setFilter={setFilter} openPolicy={openPolicy} />
      ) : tab === 'violations' ? (
        <Violations fleet={fleet} embedded={embedded} openPolicy={openPolicy} fixes={fixes} />
      ) : tab === 'presync' && app ? (
        <PreSync app={app} fixes={fixes} />
      ) : tab === 'policies' ? (
        <Policies inventory={inventory} fleet={fleet} filters={filters} embedded={embedded} openPolicy={openPolicy} />
      ) : (
        <Exceptions
          exceptions={exceptions}
          fleet={fleet}
          embedded={embedded}
          openPolicy={openPolicy}
          q={filters.q}
          multiCluster={probes.length > 1}
        />
      )}

      {policy && (
        <PolicyDrawer
          name={policy}
          policies={inventory.policies.filter((p) => p.name === policy && inCluster(p))}
          stat={fleet.policies.find((p) => p.policy === policy)}
          exceptions={exceptions}
          fleet={fleet}
          embedded={embedded}
          onClose={closePolicy}
        />
      )}
    </div>
  );
}

// Left navigation page: every application the user can see.
export const GlobalPolicies = () => {
  const state = useFleet();
  return <Dashboard state={state} embedded={false} />;
};

// Application view: the same dashboard for one application.
export const AppPolicies = ({ application }: { application: Application }) => {
  const state = useAppAsFleet(application);
  return <Dashboard state={state} embedded={true} app={application} />;
};
