// Minimal shapes of what Argo CD passes to extensions.
export interface Application {
  metadata: { name: string; namespace?: string };
  spec: { project?: string; destination?: { server?: string; name?: string; namespace?: string } };
  // Present on the full object Argo CD passes to app views.
  status?: { resources?: Array<{ group?: string; kind: string; namespace?: string; name: string; status?: string }> };
}

export interface LiveResource {
  apiVersion?: string;
  kind?: string;
  metadata?: { name?: string; namespace?: string };
}

// Backend API (backend/internal/server).
export type Outcome = 'pass' | 'fail' | 'warn' | 'error' | 'skip';

export interface ResourceRef {
  group: string;
  kind: string;
  namespace?: string;
  name: string;
}

export interface PolicyResult {
  policy: string;
  rule?: string;
  result: Outcome;
  severity?: string;
  category?: string;
  message?: string;
  source?: string;
  timestamp?: number;
  resource: ResourceRef;
  exceptions?: string[]; // exceptions that caused a skip/pass
}

export interface Summary {
  pass: number;
  fail: number;
  warn: number;
  error: number;
  skip: number;
}

export interface ReportsResponse {
  application: string;
  cluster?: string; // cluster the results were read from
  resource?: ResourceRef;
  summary: Summary;
  results: PolicyResult[];
}

// Backend /api/v1/inventory (backend/internal/inventory).
export interface PolicyRule {
  name?: string;
  expression?: string;
  message?: string;
}

export interface PolicyInfo {
  cluster?: string; // set by the UI: the cluster this policy was read from
  apiVersion: string;
  kind: string;
  name: string;
  namespace?: string;
  legacy?: boolean;
  title?: string;
  description?: string;
  category?: string;
  severity?: string;
  remediation?: string; // how to fix a violation (annotation policies.kyverno.io/remediation)
  remediationUrl?: string;
  actions: string[];
  resources: string[];
  autogen?: string[];
  operations?: string[];
  background?: boolean;
  ready?: boolean;
  status?: string;
  rules: PolicyRule[];
  created?: string;
  spec: any;
}

export interface ExceptionInfo {
  cluster?: string; // set by the UI
  apiVersion: string;
  name: string;
  namespace: string;
  legacy?: boolean;
  policies: Array<{ name: string; kind?: string; rules?: string[] }>;
  conditions: PolicyRule[];
  images?: string[];
  expiresAt?: string;
  reportResult?: string;
  properties?: Record<string, string>;
  created?: string;
  spec: any;
}

export interface InventoryResponse {
  cluster: string;
  policies: PolicyInfo[];
  exceptions: ExceptionInfo[];
}

// Signatures as implemented by Argo CD v3.6 (ui/src/app/shared/services/extensions-service.ts).
export interface ExtensionsAPI {
  registerResourceExtension(
    component: any,
    group: string,
    kind: string,
    tabTitle: string,
    opts?: { icon?: string },
  ): void;
  registerStatusPanelExtension(component: any, title: string, id: string, flyout?: any): void;
  // icon is a Font Awesome class without the "fa " prefix, e.g. "fa-shield-alt"
  registerSystemLevelExtension(component: any, title: string, path: string, icon: string): void;
  registerAppViewExtension(component: any, title: string, icon: string, shouldDisplay?: (app: Application) => boolean): void;
}

declare global {
  interface Window {
    extensionsAPI: ExtensionsAPI;
  }
}

// Backend POST /api/v1/evaluate (pre-sync check).
export interface EvalResult extends PolicyResult {
  actions?: string[]; // the policy's validation actions on the cluster
  new?: boolean; // not a violation now, would be after the sync
}

export interface EvaluateResponse {
  application: string;
  cluster: string;
  resources: number;
  skipped: string[];
  policies: number;
  summary: Summary;
  results: EvalResult[];
}
