import * as React from 'react';

// Surfaces follow Argo CD's own palette per theme (.theme-light / .theme-dark
// wrap the whole UI): white cards on gray in light, #303237-family in dark.
const CSS = `
.kyd { padding: 20px 24px 48px; font-size: 13px; line-height: 1.4; }
.kyd--embedded { padding: 16px 16px 48px; }
.theme-light .kyd, .theme-light .kyv { color: #495763; }
.theme-dark .kyd, .theme-dark .kyv { color: #dee6eb; }
.theme-light .kyd { --page: #f4f6f7; --card: #fff; --card-border: #dee6eb; --line: #eef2f4; --line-strong: #dee6eb; --muted: #6d7f8b; --hover: #f5f7f8; --input: #fff; --track: #eef2f4; --shadow: 0 1px 2px rgba(0,0,0,.06); }
.theme-dark .kyd { --page: #141517; --card: #1e1f23; --card-border: #303237; --line: #2a2c31; --line-strong: #3a3d44; --muted: #8fa4b1; --hover: #26282d; --input: #26282d; --track: #2f3238; --shadow: none; }

/* header */
.kyd-head { display: flex; align-items: center; gap: 12px; margin-bottom: 14px; }
.kyd-head__title { font-size: 20px; font-weight: 600; margin: 0; display: flex; align-items: center; gap: 10px; }
.kyd-head__icon { width: 32px; height: 32px; border-radius: 8px; background: rgba(13,173,234,.15); color: #0DADEA; display: inline-flex; align-items: center; justify-content: center; font-size: 15px; }
.kyd-head__meta { color: var(--muted); font-size: 12px; }

/* cards */
.kyd-card { background: var(--card); border: 1px solid var(--card-border); border-radius: 8px; box-shadow: var(--shadow); }
.kyd-card__head { display: flex; align-items: center; gap: 10px; padding: 14px 16px 10px; }
.kyd-card__title { font-size: 14px; font-weight: 600; margin: 0; }
.kyd-card__sub { color: var(--muted); font-size: 12px; }
.kyd-card__body { padding: 0 16px 14px; }
.kyd-card__body--flush { padding: 0 0 4px; }

/* filter bar */
.kyd-filterbar { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 10px 12px; padding: 12px 14px; margin-bottom: 16px; }
.kyd-field { display: flex; flex-direction: column; gap: 4px; flex: 1 1 120px; min-width: 110px; }
.kyd-field--grow { flex: 2 1 200px; min-width: 180px; }
.kyd-field__label { font-size: 10px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); }
.kyd .kyd-control { background: var(--input) !important; color: inherit !important; border: 1px solid var(--line-strong) !important; border-radius: 6px !important; padding: 6px 10px !important; font-size: 13px !important; height: 32px !important; margin: 0 !important; width: 100% !important; box-sizing: border-box; box-shadow: none !important; }
.kyd .kyd-control:focus { border-color: #0DADEA !important; outline: none; }
.kyd .kyd-control--active { border-color: #0DADEA !important; }
.kyd-search { position: relative; }
.kyd-search i { position: absolute; left: 10px; top: 9px; color: var(--muted); font-size: 12px; }
.kyd .kyd-search .kyd-control { padding-left: 30px !important; }

/* buttons, tabs */
.kyd-btn { display: inline-flex; align-items: center; gap: 6px; height: 32px; background: var(--input); color: inherit; border: 1px solid var(--line-strong); border-radius: 6px; padding: 0 12px; cursor: pointer; font-size: 13px; white-space: nowrap; }
.kyd-btn:hover { border-color: #0DADEA; }
.kyd-btn:disabled { opacity: .5; cursor: default; }
.kyd-btn--link { background: none; border-color: transparent; color: #0DADEA; padding: 0 6px; }
.kyd-tabs { display: flex; gap: 2px; margin-bottom: 16px; border-bottom: 1px solid var(--line-strong); }
.kyd-tab { background: none; border: 0; border-bottom: 2px solid transparent; color: inherit; opacity: .7; padding: 8px 14px; margin-bottom: -1px; cursor: pointer; font-size: 13px; font-weight: 600; }
.kyd-tab:hover { opacity: 1; }
.kyd-tab--active { border-bottom-color: #0DADEA; opacity: 1; }
.kyd-tab__count { margin-left: 6px; font-size: 11px; background: rgba(233,109,118,.18); color: #E96D76; border-radius: 9px; padding: 1px 7px; }
.kyd-tab__count--neutral { background: var(--hover); color: inherit; border: 1px solid var(--line-strong); }
.kyd-seg { display: inline-flex; border: 1px solid var(--line-strong); border-radius: 6px; overflow: hidden; }
.kyd-seg button { background: none; border: 0; color: inherit; padding: 5px 12px; cursor: pointer; font-size: 12px; opacity: .75; }
.kyd-seg button + button { border-left: 1px solid var(--line-strong); }
.kyd-seg .kyd-seg--on { background: rgba(13,173,234,.15); color: #0DADEA; opacity: 1; font-weight: 600; }

/* KPI tiles */
.kyd-kpis { display: grid; grid-template-columns: minmax(260px, 1.5fr) repeat(4, minmax(150px, 1fr)); gap: 12px; margin-bottom: 16px; }
.kyd-kpi { padding: 14px 16px; display: flex; flex-direction: column; }
.kyd-kpi__label { font-size: 12px; color: var(--muted); margin-bottom: 8px; display: flex; align-items: center; gap: 6px; }
.kyd-kpi__value { font-size: 30px; font-weight: 600; line-height: 1; }
.kyd-kpi__of { font-size: 15px; font-weight: 400; color: var(--muted); }
.kyd-kpi__detail { font-size: 12px; color: var(--muted); margin-top: auto; padding-top: 10px; }
.kyd-hero__value { font-size: 48px; font-weight: 600; line-height: 1; display: flex; align-items: center; gap: 10px; margin-bottom: 12px; }

/* layout */
.kyd-grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 16px; }
.kyd-stack > * + * { margin-top: 16px; }
@media (max-width: 1200px) { .kyd-kpis { grid-template-columns: repeat(2, 1fr); } .kyd-grid2 { grid-template-columns: 1fr; } }

/* marks */
.kyd-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; flex: none; }
.kyd-meter { height: 6px; border-radius: 3px; overflow: hidden; background: var(--track); }
.kyd-meter__fill { height: 100%; border-radius: 3px; }
.kyd-bar { display: flex; gap: 2px; height: 8px; min-width: 120px; }
.kyd-bar__seg { min-width: 3px; border-radius: 2px; }
.kyd-legend { display: inline-flex; gap: 12px; font-size: 12px; color: var(--muted); }
.kyd-legend__item { display: inline-flex; align-items: center; gap: 5px; }
.kyd-legend__swatch { width: 10px; height: 10px; border-radius: 2px; }

/* horizontal bar list (top policies, namespaces) */
.kyd-hlist { display: flex; flex-direction: column; gap: 4px; }
.kyd-hrow { display: grid; grid-template-columns: minmax(140px, 38%) 1fr 64px; align-items: center; gap: 12px; padding: 6px 8px; border-radius: 6px; cursor: default; }
.kyd-hrow--click { cursor: pointer; }
.kyd-hrow:hover { background: var(--hover); }
.kyd-hrow__name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kyd-hrow__sub { color: var(--muted); font-size: 11px; }
.kyd-hrow__track { height: 10px; background: var(--track); border-radius: 0 4px 4px 0; }
.kyd-hrow__fill { height: 10px; border-radius: 0 4px 4px 0; min-width: 2px; }
.kyd-hrow__value { text-align: right; font-variant-numeric: tabular-nums; font-weight: 600; }

/* tables */
.kyd-table { width: 100%; border-collapse: collapse; color: inherit; }
.kyd-table th { text-align: left; font-weight: 600; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; font-size: 10px; padding: 8px 12px; border-bottom: 1px solid var(--line-strong); white-space: nowrap; user-select: none; }
.kyd-table th.kyd-sortable { cursor: pointer; }
.kyd-table th.kyd-sortable:hover { color: inherit; }
.kyd-table td { padding: 10px 12px; border-bottom: 1px solid var(--line); vertical-align: middle; }
.kyd-table tbody tr:last-child td { border-bottom: 0; }
.kyd-table tbody tr:hover { background: var(--hover); }
.kyd-num { font-variant-numeric: tabular-nums; white-space: nowrap; }
.kyd-right { text-align: right !important; }
.kyd-muted { color: var(--muted); font-size: 12px; }
.kyd-link { color: #0DADEA; text-decoration: none; cursor: pointer; font-weight: 500; }
.kyd-link:hover { text-decoration: underline; }
.kyd-tag { display: inline-block; border-radius: 4px; padding: 1px 7px; font-size: 11px; background: var(--hover); border: 1px solid var(--line-strong); white-space: nowrap; }
.kyd-sev { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; font-weight: 600; text-transform: capitalize; white-space: nowrap; }
.kyd-compliance { display: inline-flex; align-items: center; gap: 8px; justify-content: flex-end; }

/* policy mode tag */
.kyd-mode { display: inline-flex; align-items: center; gap: 4px; border: 1px solid; border-radius: 4px; padding: 0 6px; font-size: 11px; font-weight: 600; white-space: nowrap; line-height: 18px; }

/* drawer */
.kyd-drawer__backdrop { position: fixed; inset: 0; background: rgba(0,0,0,.4); z-index: 2000; }
.kyd-drawer { position: fixed; top: 0; right: 0; bottom: 0; width: min(760px, 92vw); z-index: 2001; overflow-y: auto; background: var(--page); border-left: 1px solid var(--card-border); box-shadow: -8px 0 24px rgba(0,0,0,.25); animation: kyd-slide .18s ease-out; }
@keyframes kyd-slide { from { transform: translateX(40px); opacity: 0; } to { transform: none; opacity: 1; } }
.kyd-drawer__head { position: sticky; top: 0; z-index: 1; background: var(--page); padding: 18px 22px 14px; border-bottom: 1px solid var(--line-strong); }
.kyd-drawer__title { font-size: 18px; font-weight: 600; margin: 0 0 2px; }
.kyd-drawer__close { position: absolute; top: 14px; right: 16px; background: none; border: 0; color: inherit; font-size: 18px; cursor: pointer; opacity: .7; }
.kyd-drawer__close:hover { opacity: 1; }
.kyd-drawer__body { padding: 16px 22px 40px; }
.kyd-drawer__body > section + section { margin-top: 20px; }
.kyd-h5 { font-size: 11px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); margin: 0 0 8px; }
.kyd-tags { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-top: 8px; }
.kyd-stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; }
.kyd-stat { padding: 10px 12px; }
.kyd-stat__value { font-size: 20px; font-weight: 600; }
.kyd-code-block { font-family: Menlo, Consolas, monospace; font-size: 12px; line-height: 1.5; background: var(--hover); border: 1px solid var(--line-strong); border-radius: 6px; padding: 10px 12px; white-space: pre-wrap; word-break: break-word; margin: 6px 0 0; max-height: 420px; overflow: auto; }
.kyd-rule { padding: 10px 12px; }
.kyd-rule + .kyd-rule { margin-top: 8px; }
.kyd-kv { display: grid; grid-template-columns: 140px 1fr; gap: 6px 12px; font-size: 13px; }
.kyd-kv dt { color: var(--muted); }
.kyd-kv dd { margin: 0; word-break: break-word; }
.kyd-list-row { display: flex; align-items: center; gap: 10px; padding: 8px 12px; border-bottom: 1px solid var(--line); }
.kyd-list-row:last-child { border-bottom: 0; }

/* exceptions */
.kyd-exc { padding: 14px 16px; margin-bottom: 12px; }
.kyd-exc__head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.kyd-exc__grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-top: 12px; }
@media (max-width: 1100px) { .kyd-exc__grid { grid-template-columns: 1fr; } }

/* violations */
.kyd-group { margin-bottom: 10px; }
.kyd-group__head { border-radius: 8px; display: flex; align-items: center; gap: 10px; padding: 12px 14px; cursor: pointer; user-select: none; }
.kyd-group__head:hover { background: var(--hover); }
.kyd-group__body { border-top: 1px solid var(--line-strong); }

/* states */
.kyd-notice { display: flex; gap: 8px; align-items: center; border-radius: 6px; padding: 8px 12px; margin-bottom: 16px; font-size: 12px; background: rgba(244,192,48,.12); border: 1px solid rgba(244,192,48,.45); }
.kyd-error { border-radius: 6px; padding: 8px 12px; margin-bottom: 16px; color: #E96D76; background: rgba(233,109,118,.1); border: 1px solid rgba(233,109,118,.5); }
.kyd-empty { padding: 40px 24px; text-align: center; color: var(--muted); }
.kyd-empty i { font-size: 28px; display: block; margin-bottom: 10px; opacity: .6; }
.kyd-progress { height: 2px; background: rgba(13,173,234,.2); margin-bottom: 12px; border-radius: 1px; overflow: hidden; }
.kyd-progress__fill { height: 100%; background: #0DADEA; transition: width .2s; }

/* resource tab and status panel flyout */
.kyd.kyd--panel { padding: 0 0 24px; }
.kyd--panel .kyd--panel { padding: 0; }
.kyd-panel-head { display: flex; align-items: center; flex-wrap: wrap; gap: 10px 14px; padding: 10px 14px; margin-bottom: 12px; }
.kyd-panel-head__compliance { display: flex; flex-direction: column; gap: 4px; padding-right: 14px; border-right: 1px solid var(--line-strong); }
.kyd-panel-head__chips { display: flex; flex-wrap: wrap; gap: 6px; }
.kyd-chip { display: inline-flex; align-items: center; gap: 2px; height: 26px; border: 1px solid var(--line-strong); background: var(--input); color: inherit; border-radius: 13px; padding: 0 10px; cursor: pointer; font-size: 12px; text-transform: capitalize; }
.kyd-chip:hover { border-color: #0DADEA; }
.kyd-chip--on { background: rgba(13,173,234,.15); border-color: #0DADEA; color: #0DADEA; font-weight: 600; }
.kyd-chip__n { margin-left: 4px; opacity: .75; font-variant-numeric: tabular-nums; }
.kyd-msg { white-space: pre-wrap; word-break: break-word; }
.kyd-msg--clamp { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.kyd-msg--toggle { cursor: pointer; }
.kyd-msg--toggle:hover { color: #0DADEA; }
.kyd-table tr.kyd-subhead td { background: var(--hover); padding: 8px 12px; border-bottom: 1px solid var(--line-strong); }
.kyd-table tbody tr.kyd-subhead:hover { background: none; }

/* sticky table headers on long lists (cards must not clip them) */
.kyd-table th { position: sticky; top: 0; z-index: 1; background: var(--card); }

/* remediation */
.kyd-fix { border: 1px solid rgba(24,190,148,.45); background: rgba(24,190,148,.07); border-radius: 6px; padding: 8px 10px; }
.kyd-fix--compact { margin-top: 6px; }
.kyd-fix__head { display: flex; align-items: center; gap: 8px; font-size: 12px; font-weight: 600; color: #18BE94; }
.kyd-fix .kyd-code-block { background: var(--card); max-height: 260px; }
.kyd-fix-toggle { background: none; border: 0; padding: 0; margin-top: 4px; color: #18BE94; cursor: pointer; font-size: 12px; }
.kyd-fix-toggle:hover { text-decoration: underline; }

/* pre-sync check */
.kyd-verdict { display: flex; gap: 12px; align-items: flex-start; border-radius: 8px; padding: 12px 16px; margin-bottom: 12px; border: 1px solid; }
.kyd-verdict > i { font-size: 22px; margin-top: 2px; }
.kyd-verdict__title { font-size: 15px; font-weight: 600; margin-bottom: 2px; }
.kyd-verdict--block { border-color: rgba(233,109,118,.6); background: rgba(233,109,118,.1); }
.kyd-verdict--block > i { color: #E96D76; }
.kyd-verdict--warn { border-color: rgba(244,192,48,.6); background: rgba(244,192,48,.1); }
.kyd-verdict--warn > i { color: #F4C030; }
.kyd-verdict--ok { border-color: rgba(24,190,148,.55); background: rgba(24,190,148,.08); }
.kyd-verdict--ok > i { color: #18BE94; }
.kyd-verdict--neutral { border-color: var(--line-strong); background: var(--hover); }
.kyd-presync-stats { display: grid; grid-template-columns: repeat(6, 1fr); gap: 10px; margin-bottom: 12px; }
@media (max-width: 1100px) { .kyd-presync-stats { grid-template-columns: repeat(3, 1fr); } }

/* compact / responsive */
.kyd-toolbar { display: flex; align-items: center; gap: 10px 12px; margin-bottom: 12px; flex-wrap: wrap; }
.kyd-switch { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--muted); cursor: pointer; user-select: none; white-space: nowrap; }
.kyd-switch input { margin: 0; cursor: pointer; }
@media (max-width: 1400px) {
  .kyd-kpis { grid-template-columns: repeat(4, 1fr); }
  .kyd-kpis > :first-child { grid-column: 1 / -1; }
  .kyd-hero__value { font-size: 40px; }
}
@media (max-width: 900px) {
  .kyd { padding: 14px 12px 40px; }
  .kyd-kpis { grid-template-columns: repeat(2, 1fr); gap: 8px; }
  .kyd-kpi { padding: 10px 12px; }
  .kyd-kpi__value { font-size: 24px; }
  .kyd-hero__value { font-size: 32px; margin-bottom: 8px; }
  .kyd-head { flex-wrap: wrap; }
  .kyd-field, .kyd-field--grow { flex: 1 1 140px; }
  .kyd-tabs { overflow-x: auto; }
  .kyd-tab { padding: 8px 10px; white-space: nowrap; }
  .kyd-card__body--flush, .kyd-group__body { overflow-x: auto; }
  .kyd-table th, .kyd-table td { padding: 8px; }
  .kyd-hrow { grid-template-columns: minmax(100px, 40%) 1fr 52px; gap: 8px; }
  .kyd-stats { grid-template-columns: repeat(2, 1fr); }
  .kyd-kv { grid-template-columns: 110px 1fr; }
  .kyd-legend { display: none; }
}
`;

export function DashboardStyles() {
  return <style>{CSS}</style>;
}
