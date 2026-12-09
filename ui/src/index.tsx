import * as React from 'react';
import { useInventories, useReports } from './api';
import { ResultsView, Styles, SummaryCounts } from './components';
import { AppPolicies, GlobalPolicies } from './dashboard/Dashboard';
import { PreSync } from './dashboard/PreSync';
import { DashboardStyles } from './dashboard/styles';
import { Application, LiveResource, PolicyInfo, ResourceRef } from './types';

const TITLE = 'Kyverno';

// Resource tab: results for the selected resource.
const ResourceTab = ({ application, resource }: { application: Application; resource: LiveResource }) => {
  const apiVersion = resource.apiVersion || '';
  const ref: ResourceRef = {
    group: apiVersion.includes('/') ? apiVersion.split('/')[0] : '',
    kind: resource.kind || '',
    namespace: resource.metadata?.namespace || '',
    name: resource.metadata?.name || '',
  };
  const state = useReports(application, ref);
  return <ResultsView state={state} showResource={false} app={application} />;
};

// Status panel item: compact counts for the whole application.
const StatusPanel = ({ application, openFlyout }: { application: Application; openFlyout: () => void }) => {
  const { data, error } = useReports(application);
  return (
    <div className='application-status-panel__item' style={{ cursor: 'pointer' }} onClick={openFlyout}>
      <Styles />
      <div style={{ lineHeight: '19.5px', marginBottom: '0.3em' }}>
        <label className='application-status-panel__item-name' style={{ marginBottom: 0 }}>
          POLICIES
        </label>
      </div>
      <div className='application-status-panel__item-value kyv' style={{ fontSize: 14 }}>
        <i className='fa fa-shield-alt' style={{ marginRight: 6, color: '#495763' }} />
        {error && !data ? (
          <span className='kyv__muted' title={error.message}>
            unavailable
          </span>
        ) : data ? (
          <SummaryCounts summary={data.summary} compact />
        ) : (
          <span className='kyv__muted'>…</span>
        )}
      </div>
      <div className='application-status-panel__item-name kyv__muted'>Kyverno · results &amp; pre-sync check</div>
    </div>
  );
};

// Pre-sync check inside the flyout, with the documented fixes of the app's cluster.
const FlyoutPreSync = ({ application }: { application: Application }) => {
  const inventory = useInventories([{ cluster: '', app: application }]);
  const fixes = React.useMemo(() => {
    const m = new Map<string, PolicyInfo>();
    inventory.policies.forEach((p) => (p.remediation || p.remediationUrl) && !m.has(p.name) && m.set(p.name, p));
    return m;
  }, [inventory.policies]);
  return <PreSync app={application} fixes={fixes} />;
};

// Flyout opened from the status panel: every result of the application, and
// the pre-sync check of its desired state.
const Flyout = ({ application }: { application: Application }) => {
  const state = useReports(application);
  const [tab, setTab] = React.useState<'results' | 'presync'>('results');
  return (
    <div className='kyd kyd--panel' style={{ padding: '0 1em' }}>
      <DashboardStyles />
      <div className='kyd-head' style={{ marginBottom: 12 }}>
        <h3 className='kyd-head__title' style={{ fontSize: 18 }}>
          <span className='kyd-head__icon'>
            <i className='fa fa-shield-alt' />
          </span>
          Kyverno policy results
        </h3>
        <span className='kyd-tag'>{application.metadata.name}</span>
      </div>
      <div className='kyd-tabs'>
        <button className={'kyd-tab' + (tab === 'results' ? ' kyd-tab--active' : '')} onClick={() => setTab('results')}>
          <i className='fa fa-list' style={{ marginRight: 6 }} />
          Current results
        </button>
        <button className={'kyd-tab' + (tab === 'presync' ? ' kyd-tab--active' : '')} onClick={() => setTab('presync')}>
          <i className='fa fa-vial' style={{ marginRight: 6 }} />
          Pre-sync check
        </button>
      </div>
      {tab === 'results' ? <ResultsView state={state} showResource={true} app={application} /> : <FlyoutPreSync application={application} />}
    </div>
  );
};

// Kinds Kyverno commonly reports on. Groups are matched literally; the core
// group is the empty string.
const KINDS: Array<[string, string]> = [
  ['apps', 'Deployment'],
  ['apps', 'StatefulSet'],
  ['apps', 'DaemonSet'],
  ['apps', 'ReplicaSet'],
  ['batch', 'Job'],
  ['batch', 'CronJob'],
  ['', 'Pod'],
  ['', 'Service'],
  ['', 'ConfigMap'],
  ['', 'Secret'],
  ['', 'ServiceAccount'],
  ['', 'Namespace'],
  ['', 'PersistentVolumeClaim'],
  ['networking.k8s.io', 'Ingress'],
  ['networking.k8s.io', 'NetworkPolicy'],
  ['rbac.authorization.k8s.io', 'Role'],
  ['rbac.authorization.k8s.io', 'RoleBinding'],
  ['rbac.authorization.k8s.io', 'ClusterRole'],
  ['rbac.authorization.k8s.io', 'ClusterRoleBinding'],
];

((window: Window) => {
  const api = window.extensionsAPI;
  if (!api) return;
  for (const [group, kind] of KINDS) {
    api.registerResourceExtension(ResourceTab, group, kind, TITLE, { icon: 'fa fa-shield-alt' });
  }
  api.registerStatusPanelExtension(StatusPanel, TITLE, 'kyverno', Flyout);

  // Left navigation page across all applications. Argo CD appends extension
  // pages to the end of the navigation; the position can't be chosen.
  if (api.registerSystemLevelExtension) {
    api.registerSystemLevelExtension(GlobalPolicies, 'Policies', '/policies', 'fa-shield-alt');
  }
  // Extra view in each application (next to tree / network / list).
  if (api.registerAppViewExtension) {
    api.registerAppViewExtension(AppPolicies, 'Policies', 'fa-shield-alt');
  }
})(window);
