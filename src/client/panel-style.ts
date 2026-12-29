/** 页面与面板底色沿用 DSH，记忆类型、状态和图表使用独立强调色。 */
export const PANEL_CSS = `
.dam-root {
  --dam-bg: var(--dsw-alias-bg-base, #f8f9fb);
  --dam-surface: var(--dsw-alias-bg-layer-1, #fff);
  --dam-soft: var(--dsw-alias-bg-layer-2, #eff2f6);
  --dam-ink: var(--dsw-alias-label-primary, #17222f);
  --dam-muted: var(--dsw-alias-label-secondary, #536174);
  --dam-line: var(--dsw-alias-border-l1, #dce2ea);
  --dam-line-strong: var(--dsw-alias-border-l2, #bfc9d6);
  --dam-accent: var(--dsw-alias-brand-primary, #315fb3);
  --dam-warn: var(--dsw-alias-state-warn-primary, #b17227);
  --dam-danger: var(--dsw-alias-state-error-primary, #bc4044);
  --dam-hover: var(--dsw-alias-interactive-bg-hover, #edf1f7);
  --dam-selected: color-mix(in srgb, var(--dam-surface) 88%, var(--dam-accent));
  --dam-green: #21654e;
  --dam-on-green: #fff;
  --dam-blue: #2e5a83;
  --dam-on-blue: #fff;
  --dam-plum: #6e4887;
  --dam-on-plum: #fff;
  --dam-clay: #963f31;
  --dam-gold: #815016;
  --dam-chart-fill: #4b7b96;
  --dam-chart-cut: #b4583e;
  color: var(--dam-ink);
  width: 100%;
  height: 100%;
  overflow: auto;
  container-type: inline-size;
  scrollbar-width: thin;
}
:where(body[data-ds-dark-theme]) .dam-root {
  --dam-green: #8cd7b4;
  --dam-on-green: #17352a;
  --dam-blue: #a3c7eb;
  --dam-on-blue: #172c42;
  --dam-plum: #d0b1e7;
  --dam-on-plum: #271631;
  --dam-clay: #f4a391;
  --dam-gold: #efc385;
  --dam-chart-fill: #6d9db9;
  --dam-chart-cut: #df8a70;
}
.dam-root *, .dam-root *::before, .dam-root *::after { box-sizing: border-box; }
.dam-shell {
  width: 100%;
  max-width: 1560px;
  padding: 14px clamp(12px, 1.8cqi, 28px) 16px;
  margin-inline: auto;
  font-size: 13px;
  line-height: 1.55;
}
.dam-shell h1, .dam-shell h2, .dam-shell h3, .dam-shell h4, .dam-shell p { margin: 0; }
.dam-shell h1 { font-size: 20px; line-height: 1.24; font-weight: 650; letter-spacing: -0.02em; }
.dam-shell h2 { font-size: 16px; line-height: 1.4; font-weight: 620; }
.dam-shell h3 { font-size: 13px; line-height: 1.45; font-weight: 620; }
.dam-shell h4 { font-size: 12px; line-height: 1.45; font-weight: 620; }
.dam-shell :is(button, input, textarea, select) { font: inherit; }
.dam-shell :is(button, a, summary, input, textarea, select, [tabindex="0"]):focus-visible {
  outline: 2px solid var(--dam-accent);
  outline-offset: 2px;
}
.dam-shell button { cursor: pointer; touch-action: manipulation; }
.dam-shell button:disabled { cursor: default; opacity: .5; }
.dam-shell [hidden] { display: none !important; }
.dam-shell svg { flex: none; }
.dam-note { color: var(--dam-muted); font-size: 12px; overflow-wrap: anywhere; }
.dam-ellipsize { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dam-danger-text { color: var(--dam-danger) !important; }
.dam-pane { min-width: 0; padding-top: 12px; }
.dam-header, .dam-section-head, .dam-event-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.dam-header { justify-content: flex-start; flex-wrap: wrap; gap: 10px 20px; padding-bottom: 12px; border-bottom: 1px solid var(--dam-line); }
.dam-brand { display: flex; align-items: center; gap: 8px; }
.dam-brand-icon { display: grid; place-items: center; width: 30px; height: 30px; border-radius: 8px; background: var(--dam-green); color: var(--dam-on-green); }
.dam-brand-icon svg { width: 20px; height: 20px; }
.dam-header-actions { margin-inline-start: auto; }
.dam-header-actions, .dam-actions { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.dam-btn, .dam-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 34px;
  padding: 5px 10px;
  border: 1px solid var(--dam-line-strong);
  border-radius: 6px;
  background: var(--dam-surface);
  color: var(--dam-ink);
  white-space: nowrap;
}
.dam-icon-btn { width: 34px; padding: 0; background: transparent; border-color: transparent; color: var(--dam-muted); }
.dam-btn:not(:disabled):hover, .dam-icon-btn:not(:disabled):hover { background: var(--dam-hover); }
.dam-btn-quiet { background: transparent; border-color: transparent; }
.dam-btn-primary {
  background: var(--dsw-alias-button-primary-fill, #315fb3);
  border-color: transparent;
  color: var(--dsw-alias-label-primary-foreground, #fff);
  font-weight: 600;
}
.dam-btn-primary:not(:disabled):hover { background: var(--dsw-alias-button-primary-hover, #274d96); }
.dam-btn-danger { color: var(--dam-danger); border-color: color-mix(in srgb, var(--dam-danger) 55%, var(--dam-line)); }
.dam-btn-danger:not(:disabled):hover { background: color-mix(in srgb, var(--dam-danger) 10%, var(--dam-surface)); }
.dam-text-action {
  border: 0;
  padding: 1px 0;
  background: transparent;
  color: var(--dam-accent);
  text-align: left;
  text-decoration: underline;
  text-underline-offset: 3px;
  overflow-wrap: anywhere;
}
.dam-action-count, .dam-tab-count, .dam-list-count {
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  min-width: 18px;
  text-align: center;
  padding-inline: 4px;
  border-radius: 4px;
  color: var(--dam-muted);
  background: var(--dam-soft);
}
.dam-tabs {
  display: flex; gap: 2px; padding: 3px; max-width: 100%; overflow-x: auto;
  border-radius: 8px; background: var(--dam-soft); scrollbar-width: thin;
}
.dam-tab {
  display: flex; align-items: center; justify-content: center; gap: 5px;
  min-height: 30px; padding: 3px 12px; border: 1px solid transparent; border-radius: 5px;
  white-space: nowrap; background: transparent; color: var(--dam-muted);
}
.dam-tab:hover { color: var(--dam-ink); }
.dam-tab[aria-selected="true"] {
  color: var(--dam-green); background: var(--dam-surface); border-color: var(--dam-line); font-weight: 650;
}
.dam-tab-count { color: var(--dam-clay); }
.dam-tab:focus-visible { outline-offset: -3px; }
.dam-notice {
  margin-top: 12px;
  padding: 3px 6px 3px 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  border: 1px solid var(--dam-line);
  border-radius: 6px;
  overflow-wrap: anywhere;
  background: var(--dam-surface);
}
.dam-notice[data-error] { border-inline-start: 3px solid var(--dam-danger); }
.dam-library-tools { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; padding: 8px 10px; background: var(--dam-surface); border-bottom: 1px solid var(--dam-line); border-radius: 9px 9px 0 0; }
.dam-shell .dam-search-status { margin-bottom: 10px; }
.dam-search {
  flex: 1 1 160px;
  max-width: 390px;
  min-width: 0;
  min-height: 32px;
  display: flex;
  align-items: center;
  gap: 9px;
  padding-inline: 11px 4px;
  border: 1px solid var(--dam-line-strong);
  border-radius: 6px;
  color: var(--dam-muted);
  background: var(--dam-surface);
}
.dam-search:focus-within { border-color: var(--dam-accent); }
.dam-search input {
  min-width: 0;
  flex: 1;
  height: 30px;
  background: transparent;
  color: var(--dam-ink);
  border: 0;
  padding: 0;
}
.dam-search input::placeholder { color: var(--dam-muted); }
.dam-search input::-webkit-search-cancel-button { appearance: none; }
.dam-search .dam-icon-btn { min-height: 28px; width: 28px; }
.dam-event-timeline { margin: 0 0 12px; }
.dam-event-timeline h3 { margin: 0 0 7px; font-size: 13px; color: var(--dam-ink); }
.dam-event-months { display: flex; flex-wrap: wrap; gap: 6px; }
.dam-event-month { position: relative; overflow: hidden; padding-bottom: 6px; font-variant-numeric: tabular-nums; }
.dam-event-month[aria-pressed="true"] { color: var(--dam-ink); border-color: var(--dam-plum); background: var(--dam-selected); }
.dam-event-month-bar { position: absolute; inset: auto auto 0 0; height: 3px; background: var(--dam-plum); pointer-events: none; }
.dam-filter-menu { position: relative; flex: none; }
.dam-filter-toggle { min-height: 32px; padding-inline: 12px; }
.dam-filter-toggle:is([aria-expanded="true"], [data-active]) {
  border-color: color-mix(in srgb, var(--dam-accent) 55%, var(--dam-line));
  color: var(--dam-accent); background: var(--dam-selected);
}
.dam-filter-toggle .dam-action-count { color: inherit; background: var(--dam-surface); border-radius: 9px; }
.dam-filter-panel {
  position: absolute; z-index: 4; inset-block-start: calc(100% + 6px); inset-inline-end: 0;
  display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 10px 14px;
  width: min(300px, 90cqi); padding: 12px; border-radius: 9px;
  background: var(--dam-surface); border: 1px solid var(--dam-line-strong);
  box-shadow: 0 8px 24px rgb(0 0 0 / 16%), 0 2px 6px rgb(0 0 0 / 6%);
}
.dam-filter-panel label { display: grid; grid-column: 1 / -1; grid-template-columns: subgrid; align-items: center; }
.dam-filter-panel label > span { color: var(--dam-muted); }
.dam-filter-panel .dam-select { width: 100%; min-width: 0; max-width: none; }
.dam-filter-panel .dam-text-action { grid-column: 1 / -1; justify-self: end; min-height: 26px; text-decoration: none; }
.dam-filter-panel .dam-text-action:disabled { color: var(--dam-muted); }
.dam-filter-panel .dam-text-action:enabled:hover { text-decoration: underline; }
.dam-select {
  min-height: 36px;
  max-width: min(100%, 190px);
  padding: 4px 8px;
  background: var(--dam-surface);
  border: 1px solid var(--dam-line-strong);
  border-radius: 6px;
  color: var(--dam-ink);
  text-overflow: ellipsis;
}
.dam-library { container: dam-library / inline-size; border: 1px solid var(--dam-line-strong); border-radius: 10px; background: var(--dam-surface); }
.dam-library-grid {
  display: grid;
  grid-template-columns: clamp(225px, 28%, 340px) minmax(0, 1fr);
  height: max(380px, calc(100dvh - 154px));
  grid-template-rows: minmax(0, 1fr);
  background: var(--dam-surface);
  border-radius: 0 0 9px 9px;
}
.dam-record-list {
  display: flex; flex-direction: column; min-width: 0; overflow: hidden;
  border-inline-end: 1px solid var(--dam-line);
  background: color-mix(in srgb, var(--dam-soft) 48%, var(--dam-surface));
  border-radius: 0 0 0 9px;
}
.dam-sidebar-head, .dam-sidebar-heading { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; }
.dam-sidebar-head {
  flex: none; justify-content: space-between; min-height: 35px; padding: 6px 12px;
  background: var(--dam-surface); border-block-end: 1px solid var(--dam-line);
}
.dam-shell .dam-sidebar-title { font-size: 14px; }
.dam-sidebar-count, .dam-sidebar-loading { color: var(--dam-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.dam-project-head {
  display: flex; align-items: center; width: 100%; gap: 5px; min-height: 38px; padding: 6px 10px 6px 6px;
  border: 0; color: var(--dam-ink); background: transparent; text-align: start; scroll-margin-top: 52px;
}
.dam-project-list { min-height: 0; overflow: auto; scrollbar-width: thin; }
.dam-project-group[data-scope="user"] { display: contents; }
.dam-project-head[data-scope="user"] {
  position: sticky; inset-block-start: 0; z-index: 1; background: var(--dam-surface);
  border-block-end: 1px solid var(--dam-line);
}
.dam-project-head:hover { background: var(--dam-hover); }
.dam-project-head[aria-expanded="true"] { color: var(--dam-green); background: color-mix(in srgb, var(--dam-green) 9%, var(--dam-surface)); }
.dam-project-chevron { display: inline-flex; color: var(--dam-muted); }
.dam-project-head[aria-expanded="true"] .dam-project-chevron { transform: rotate(90deg); }
@media (prefers-reduced-motion: no-preference) { .dam-project-chevron { transition: transform 120ms ease; } }
.dam-project-head[data-scope="user"] > svg { color: var(--dam-plum); }
.dam-project-name { flex: 1; font-weight: 600; white-space: normal; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.dam-project-count { min-width: 2ch; color: var(--dam-muted); font-size: 12px; font-variant-numeric: tabular-nums; text-align: end; }
.dam-shell :is(.dam-project-head, .dam-record):focus-visible { outline-offset: -2px; }
.dam-records { background: var(--dam-surface); scrollbar-width: thin; }
@container dam-library (width > 600px) {
  .dam-project-group:not(:only-of-type) .dam-records { max-height: clamp(250px, calc(100dvh - 325px), 800px); overflow: auto; }
}
.dam-records, .dam-review-list { list-style: none; padding: 0; margin: 0; }
.dam-records li { content-visibility: auto; contain-intrinsic-block-size: auto 52px; }
.dam-record {
  position: relative;
  width: 100%;
  display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; align-content: center; gap: 2px 6px;
  min-height: 52px; padding: 6px 12px 6px 18px; text-align: start; scroll-margin-top: 52px;
  color: var(--dam-ink);
  background: transparent;
  border: 0;
  border-block-end: 1px solid var(--dam-line);
  border-radius: 0;
}
:is(.dam-record, .dam-inspector-kind)[data-kind="project"] { --dam-kind-ink: var(--dam-green); }
:is(.dam-record, .dam-inspector-kind)[data-kind="user"] { --dam-kind-ink: var(--dam-plum); }
:is(.dam-record, .dam-inspector-kind)[data-kind="feedback"] { --dam-kind-ink: var(--dam-clay); }
:is(.dam-record, .dam-inspector-kind)[data-kind="reference"] { --dam-kind-ink: var(--dam-blue); }
.dam-record:not(:disabled):hover { background: var(--dam-hover); }
.dam-record[aria-current="true"] { background: color-mix(in srgb, var(--dam-green) 12%, var(--dam-surface)); box-shadow: inset 3px 0 var(--dam-green); }
.dam-record-title, .dam-record-summary { display: flex; align-items: center; gap: 7px; min-width: 0; }
.dam-record-title { font-size: 13px; font-weight: 610; }
.dam-record-title svg { color: var(--dam-muted); }
.dam-record-summary { grid-column: 1 / -1; color: var(--dam-muted); font-size: 11.5px; }
.dam-record .dam-state { font-size: 11px; gap: 4px; }
.dam-record-kind, .dam-inspector-kind {
  flex: none;
  padding-inline: 4px;
  border-radius: 3px;
  color: var(--dam-kind-ink, var(--dam-muted));
  background: color-mix(in srgb, currentColor 9%, transparent);
  font-weight: 600;
}
.dam-index-size { color: var(--dam-muted); font-variant-numeric: tabular-nums; }
:is(.dam-state, .dam-evidence-box)[data-state="candidate"], .dam-state[data-state="expired"] { --dam-state-ink: var(--dam-gold); }
:is(.dam-state, .dam-evidence-box)[data-state="disputed"] { --dam-state-ink: var(--dam-clay); }
:is(.dam-state, .dam-evidence-box)[data-state="verified"] { --dam-state-ink: var(--dam-green); }
.dam-state[data-state="superseded"] { --dam-state-ink: var(--dam-plum); }
.dam-state { display: inline-flex; align-items: baseline; gap: 6px; color: var(--dam-state-ink, var(--dam-muted)); font-size: 12px; white-space: nowrap; }
.dam-state::before { content: ''; width: 6px; height: 6px; flex: none; border-radius: 50%; background: var(--dam-state-ink, var(--dam-line-strong)); align-self: center; }
.dam-inspector {
  overflow-wrap: anywhere;
  overflow: auto;
  min-width: 0;
  padding: 18px clamp(14px, 2cqi, 28px);
  scrollbar-width: thin;
}
.dam-back { display: none; margin: -5px 0 9px -6px; }
.dam-inspector-titlebar, .dam-inspector-meta { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; }
.dam-inspector-titlebar { justify-content: space-between; }
.dam-inspector-meta { color: var(--dam-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.dam-detail-badges { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 9px; }
.dam-badge { display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px; border: 1px solid var(--dam-line); border-radius: 999px; color: var(--dam-muted); font-size: 11px; font-weight: 600; }
.dam-badge[data-badge="dirty"] { color: var(--dam-warn); border-color: var(--dam-warn); }
.dam-badge[data-badge="saved"] { color: var(--dam-green); border-color: var(--dam-green); }
.dam-badge[data-badge="clean"] { color: var(--dam-green); border-color: var(--dam-green); }
.dam-detail-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; margin: 12px 0; padding-block: 7px; border-block: 1px solid var(--dam-line); }
.dam-detail-toolbar .dam-actions { gap: 2px; margin-inline-start: 4px; }
.dam-detail-toolbar .dam-actions .dam-btn { min-height: 28px; padding: 3px 8px; border-color: transparent; background: transparent; }
.dam-detail-toolbar .dam-icon-btn { min-height: 28px; width: 28px; }
.dam-detail-toolbar .dam-actions .dam-btn:hover { background: var(--dam-hover); }
.dam-metadata { margin-top: 12px; padding-block: 8px; border-top: 1px solid var(--dam-line); }
.dam-metadata summary { width: fit-content; cursor: pointer; font-weight: 600; }
.dam-metadata summary { color: var(--dam-muted); font-size: 12px; }
.dam-metadata .dam-record-facts { border: 0; margin: 0; }
.dam-index-scopes { margin: 0; padding-inline-start: 20px; }
.dam-mode-toggle { display: inline-flex; border: 1px solid var(--dam-line); border-radius: 6px; overflow: hidden; }
.dam-mode-btn { min-height: 28px; padding: 3px 12px; border: 0; background: transparent; color: var(--dam-muted); font: inherit; font-size: 12px; font-weight: 600; cursor: pointer; }
.dam-mode-btn[aria-pressed="true"] { background: var(--dam-hover); color: var(--dam-ink); }
.dam-mode-btn[aria-pressed="true"]:disabled { opacity: 1; cursor: default; }
.dam-shell .dam-mode-btn:focus-visible { outline-offset: -2px; }
.dam-discard-confirm { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.dam-discard-confirm .dam-actions { flex-wrap: wrap; }
.dam-editor-badges { display: flex; gap: 6px; }
.dam-inspector-head { overflow-wrap: anywhere; }
.dam-inspector-location { display: flex; align-items: center; gap: 7px; margin-bottom: 9px; color: var(--dam-muted); font-size: 12px; }
.dam-inspector-head h2 { font-size: clamp(19px, 2cqi, 25px); line-height: 1.35; letter-spacing: -.01em; }
.dam-inspector-head p { margin-top: 5px; color: var(--dam-muted); }
.dam-record-facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(130px, 100%), 1fr)); gap: 9px 14px; margin: 15px 0; padding: 11px 0; border-block-start: 1px solid var(--dam-line); }
.dam-record-facts dt, .dam-event-metrics dt { color: var(--dam-muted); font-size: 11px; }
.dam-record-facts dd, .dam-event-metrics dd { margin: 1px 0 0; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.dam-evidence-box {
  padding: 11px 13px;
  border-inline-start: 2px solid var(--dam-state-ink, var(--dam-line-strong));
  background: var(--dam-soft);
  margin-bottom: 15px;
}
.dam-evidence-box h3 { color: var(--dam-state-ink, var(--dam-ink)); }
.dam-evidence-box .dam-btn-primary {
  background: var(--dam-green);
  border-color: var(--dam-green);
  color: var(--dam-on-green);
}
.dam-evidence-box .dam-btn-primary:not(:disabled):hover { background: color-mix(in srgb, var(--dam-green) 89%, var(--dam-ink)); }
.dam-evidence-box blockquote { margin: 7px 0; overflow-wrap: anywhere; }
.dam-evidence-box p + p { margin-top: 6px; }
.dam-evidence-box .dam-actions, .dam-evidence-box > button { margin-top: 10px; }
.dam-evidence-source { display: flex; align-items: baseline; gap: 8px; color: var(--dam-muted); font-size: 11px; }
.dam-evidence-source code { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dam-body-section { margin-block: 12px; }
.dam-body {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: inherit;
  font-size: 14px;
  line-height: 1.75;
  margin: 5px 0 0;
}
.dam-markdown { white-space: normal; min-width: 0; max-width: 100%; }
.dam-markdown :is(h1, h2, h3, h4, h5, h6) { margin: 1.25em 0 .45em; font-weight: 650; line-height: 1.35; color: var(--dam-ink); }
.dam-markdown h1 { font-size: 1.55em; }
.dam-markdown h2 { font-size: 1.32em; }
.dam-markdown h3 { font-size: 1.16em; }
.dam-markdown h4 { font-size: 1.05em; }
.dam-markdown h5 { font-size: 1em; }
.dam-markdown h6 { font-size: .95em; color: var(--dam-muted); }
.dam-markdown :is(p, blockquote, ul, ol, pre, .dam-table-scroll) { margin: .8em 0; }
.dam-markdown :is(ol, ul) { padding-inline-start: 1.65em; }
.dam-markdown ul { list-style: disc; }
.dam-markdown ol { list-style: decimal; }
.dam-markdown li > :is(ul, ol, p) { margin-block: .25em; }
.dam-markdown li + li { margin-top: .2em; }
.dam-markdown li::marker { color: var(--dam-muted); }
.dam-markdown .task-list-item { list-style: none; }
.dam-markdown input[type="checkbox"] { margin-inline: -1.5em .35em; accent-color: var(--dam-accent); }
.dam-markdown blockquote { padding-inline-start: 1em; border-inline-start: 3px solid var(--dam-line-strong); color: var(--dam-muted); }
.dam-markdown a { color: var(--dam-accent); text-decoration: underline; text-underline-offset: .18em; }
.dam-markdown img { display: block; max-width: 100%; height: auto; border-radius: 6px; }
.dam-markdown .dam-image { max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
.dam-markdown :is(code, pre) { font: .93em/1.6 ui-monospace, Consolas, monospace; }
.dam-markdown code { padding: .12em .34em; border-radius: 4px; background: var(--dam-soft); }
.dam-markdown pre, .dam-markdown .dam-table-scroll { max-width: 100%; overflow-x: auto; border: 1px solid var(--dam-line); border-radius: 6px; }
.dam-markdown pre { padding: 12px 14px; background: var(--dam-soft); white-space: pre; overflow-wrap: normal; tab-size: 4; }
.dam-markdown pre code { padding: 0; background: transparent; font: inherit; }
.dam-markdown :is(.hljs-keyword, .hljs-selector-tag, .hljs-literal) { color: var(--dam-plum); }
.dam-markdown :is(.hljs-string, .hljs-regexp, .hljs-addition) { color: var(--dam-green); }
.dam-markdown :is(.hljs-title, .hljs-built_in, .hljs-name, .hljs-type) { color: var(--dam-blue); }
.dam-markdown :is(.hljs-number, .hljs-attr, .hljs-deletion) { color: var(--dam-clay); }
.dam-markdown :is(.hljs-comment, .hljs-quote) { color: var(--dam-muted); font-style: italic; }
.dam-markdown table { width: 100%; border-collapse: collapse; font-size: .96em; }
.dam-markdown :is(th, td) { border: 1px solid var(--dam-line); padding: 6px 11px; text-align: start; min-width: 5em; }
.dam-markdown th { background: var(--dam-soft); font-weight: 600; }
.dam-markdown hr { margin: 1.25em 0; border: 0; border-top: 1px solid var(--dam-line); }
.dam-markdown .footnotes { border-top: 1px solid var(--dam-line); margin-top: 1.4em; font-size: .9em; color: var(--dam-muted); }
.dam-markdown > :first-child { margin-top: 0; }
.dam-markdown > :last-child { margin-bottom: 0; }
.dam-delete-confirm { margin-top: 11px; padding: 10px 12px; border: 1px solid var(--dam-line); border-inline-start: 2px solid var(--dam-danger); }
.dam-delete-confirm p { margin-bottom: 7px; }
.dam-editor { display: grid; gap: 11px; margin-top: 15px; }
.dam-editor label { display: grid; gap: 5px; }
.dam-editor :is(input, textarea) {
  width: 100%;
  min-height: 34px;
  padding: 6px 8px;
  color: var(--dam-ink);
  border: 1px solid var(--dam-line-strong);
  border-radius: 6px;
  background: var(--dam-surface);
}
.dam-editor textarea { resize: vertical; }
.dam-empty { display: grid; justify-items: start; gap: 7px; min-height: 158px; padding: 27px 19px; border: 1px solid var(--dam-line); border-radius: 8px; }
.dam-empty p { color: var(--dam-muted); }
.dam-index-usage {
  display: flex;
  align-items: center;
  gap: 10px;
  width: auto;
  max-width: 100%;
  padding: 4px 8px;
  min-height: 32px;
  color: var(--dam-ink);
  border: 1px solid var(--dam-line);
  border-radius: 6px;
  background: transparent;
  text-align: start;
}
.dam-index-usage:hover { background: var(--dam-hover); }
.dam-index-label { flex: none; font-size: 12px; }
.dam-index-size { font-size: 12px; white-space: nowrap; }
.dam-index-meter {
  width: 44px;
  height: 5px;
  overflow: hidden;
  background: var(--dam-line);
  border-radius: 2px;
  display: flex;
}
.dam-index-meter i { height: 100%; background: var(--dam-accent); }
.dam-index-meter i + i { background: var(--dam-line-strong); }
.dam-index-meter[data-over] i:first-child { background: var(--dam-warn); }
.dam-index-body { display: grid; gap: 9px; }
.dam-index-body > button { justify-self: start; }
.dam-index-preview { padding: 10px; background: var(--dam-soft); border-radius: 6px; max-block-size: min(54dvh, 600px); overflow: auto; }
.dam-history-button { margin: 0 0 12px; }
.dam-history-date { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
.dam-history-date input { min-height: 34px; max-width: 100%; padding: 4px 7px; border: 1px solid var(--dam-line-strong); border-radius: 6px; background: var(--dam-surface); color: var(--dam-ink); }
.dam-shell .dam-history-result { margin-bottom: 12px; }
.dam-history-issues { margin: 0 0 12px; padding: 8px 12px 8px 28px; border-inline-start: 2px solid var(--dam-warn); }
.dam-history-version { display: grid; justify-items: start; gap: 8px; min-width: 0; padding: 8px 10px; }
.dam-history-version .dam-evidence-box { width: 100%; margin: 0; }
.dam-procedure-body { display: grid; gap: 8px; margin: 0; }
.dam-procedure-body > div { min-width: 0; padding: 8px 10px; border: 1px solid var(--dam-line); border-radius: 6px; }
.dam-procedure-body dt { color: var(--dam-clay); font-weight: 600; }
.dam-procedure-body dd { margin: 0; min-width: 0; }
.dam-history-split .dam-split-option { flex-wrap: wrap; }
.dam-workspace-tools { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
.dam-workspace-tools h2 { font-size: 14px; margin-inline-end: 6px; }
.dam-extract-form { display: grid; gap: 10px; }
.dam-legacy-button { margin-bottom: 8px; }
.dam-library :is(.dam-search-status, .dam-event-timeline) { padding: 7px 12px; margin: 0; }
.dam-legacy-button { color: var(--dam-gold); }
.dam-reference-button { color: var(--dam-blue); }
.dam-reference-form, .dam-reference-fields label { display: grid; gap: 8px; min-width: 0; }
.dam-reference-form { gap: 13px; }
.dam-reference-form .dam-reference-allow {
  background: var(--dam-blue);
  border-color: var(--dam-blue);
  color: var(--dam-on-blue);
  font-weight: 600;
}
.dam-reference-form .dam-reference-allow:not(:disabled):hover {
  background: color-mix(in srgb, var(--dam-blue) 94%, var(--dam-surface));
}
.dam-reference-form .dam-reference-allow:disabled {
  background: var(--dam-soft);
  border-color: var(--dam-line);
  color: var(--dam-ink);
  opacity: 1;
}
.dam-reference-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.dam-reference-fields .dam-select { width: 100%; max-width: none; min-width: 0; }
.dam-session-memory-picker { display: grid; gap: 7px; min-width: 0; }
.dam-session-memory-picker .dam-select { width: 100%; min-width: 0; max-width: none; }
.dam-session-memory-modes { display: grid; gap: 6px; min-width: 0; margin: 0; padding: 0; border: 0; }
.dam-session-memory-modes label {
  display: flex; align-items: baseline; gap: 8px; padding: 8px 10px; border: 1px solid var(--dam-line);
  border-radius: 6px; cursor: pointer;
}
.dam-session-memory-modes label:has(:checked) { border-color: var(--dam-accent); background: var(--dam-selected); }
.dam-session-memory-modes:disabled label { cursor: default; }
.dam-session-memory-modes input { margin: 0; accent-color: var(--dam-accent); }
.dam-session-memory-modes small { display: block; }
.dam-split { display: grid; grid-template-columns: clamp(165px, 22%, 260px) minmax(0, 1fr); gap: 12px; align-items: start; }
.dam-split-nav {
  display: grid;
  gap: 3px;
  min-width: 0;
  padding: 5px;
  border: 1px solid var(--dam-line);
  border-radius: 8px;
  background: var(--dam-surface);
}
.dam-split-option {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  min-height: 37px;
  padding: 7px 9px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--dam-ink);
  text-align: start;
}
.dam-split-option > :first-child { overflow-wrap: anywhere; }
.dam-split-option:hover { background: var(--dam-hover); }
.dam-split-option[aria-pressed="true"] {
  background: var(--dam-selected);
  border-color: var(--dam-line);
  box-shadow: inset 2px 0 var(--dam-split-accent, var(--dam-accent));
  font-weight: 600;
}
.dam-activity, .dam-settings-form { display: grid; gap: 10px; }
.dam-audit-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 12px; }
.dam-audit-toolbar .dam-select { max-width: min(100%, 560px); }
.dam-audit-run { padding: 0 16px 12px; }
.dam-surface, .dam-activity-overview { min-width: 0; border: 1px solid var(--dam-line); border-radius: 8px; background: var(--dam-surface); }
.dam-section-head { align-items: baseline; padding: 9px 14px; }

.dam-section-head .dam-note { margin-top: 3px; }
.dam-section-empty { padding: 1px 16px 15px; }
.dam-review-list > li {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 8px 16px;
  border-block-start: 1px solid var(--dam-line);
}
.dam-review-main { display: grid; gap: 1px; flex: 1; min-width: 0; overflow-wrap: anywhere; }
.dam-review-name { font-weight: 560; }
.dam-review-main code { color: var(--dam-muted); font-size: 11px; }
.dam-maintenance { --dam-split-accent: var(--dam-green); }
.dam-maintenance-content { min-width: 0; }
.dam-maintenance-content .dam-review-list { max-block-size: min(60dvh, 600px); overflow: auto; scrollbar-width: thin; }
.dam-activity-split {
  display: grid;
  grid-template-columns: minmax(0, 1.12fr) minmax(0, 1fr);
  border-block-start: 1px solid var(--dam-line);
}
.dam-chart-legend { display: flex; flex-wrap: wrap; gap: 4px 14px; }
.dam-legend-limit, .dam-legend-excluded { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; color: var(--dam-muted); font-size: 11px; }
.dam-legend-limit::before { content: ''; width: 16px; border-block-start: 1px dashed var(--dam-plum); }
.dam-legend-excluded::before { content: ''; width: 10px; height: 8px; background: var(--dam-chart-cut); border-radius: 2px; }
.dam-chart-scroll { min-width: 0; overflow-x: auto; scrollbar-width: thin; padding-block: 3px 4px; }
.dam-chart { margin: 13px 16px; min-width: 0; align-self: start; display: grid; grid-template-columns: 49px minmax(0, 1fr); column-gap: 8px; }
.dam-chart-axes { display: flex; flex-direction: column; align-items: end; justify-content: space-between; block-size: 142px; padding-block: 3px 1px; color: var(--dam-muted); font-size: 10px; }
.dam-chart-plot { position: relative; height: 139px; border-block-end: 1px solid var(--dam-line-strong); }
.dam-chart-mid, .dam-chart-limit { position: absolute; inset-inline: 0; border-block-start: 1px solid var(--dam-line); pointer-events: none; }
.dam-chart-mid { bottom: 50%; }
.dam-chart-limit { border-block-start: 1px dashed var(--dam-plum); z-index: 1; }
.dam-chart-bars { position: absolute; inset: 0 0 0; display: flex; align-items: stretch; gap: min(1.05cqi, 9px); padding-inline: 3px; }
.dam-chart-bar {
  --dam-bar-fill: var(--dam-chart-fill);
  min-width: 12px;
  flex: 1;
  padding: 0;
  border: 0;
  background: transparent;
  display: flex;
  align-items: end;
  justify-content: center;
}
.dam-chart-bar span { width: 100%; max-width: 50px; background: var(--dam-bar-fill); border-radius: 3px 3px 0 0; }
.dam-chart-bar[data-excluded] { --dam-bar-fill: var(--dam-chart-cut); }
.dam-chart-bar[data-excluded] span { border-block-start: 3px solid var(--dam-clay); }
.dam-chart-bar:is(:hover, [aria-pressed="true"]) span { background: color-mix(in srgb, var(--dam-bar-fill) 75%, var(--dam-ink)); }
.dam-chart-bar[aria-pressed="true"] span { box-shadow: inset 0 0 0 1px var(--dam-ink); }
.dam-chart-bar:focus-visible { outline-offset: -2px; }
.dam-chart figcaption {
  grid-column: 2;
  margin-top: 7px;
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 5px;
  color: var(--dam-muted);
  font-size: 10.5px;
}
.dam-event {
  min-width: 0;
  padding: 12px 16px 15px;
  border-inline-start: 1px solid var(--dam-line);
  max-block-size: min(52dvh, 430px);
  overflow: auto;
  scrollbar-width: thin;
  overflow-wrap: anywhere;
}
.dam-event:focus-visible { outline-offset: -3px; }
.dam-event-head { align-items: start; flex-wrap: wrap; }
.dam-event-head > div { min-width: 0; }
.dam-event-head time { font-size: 11px; color: var(--dam-muted); }
.dam-shell .dam-event-session { font-size: 11px; }
.dam-event-metrics { display: flex; gap: 20px; flex-wrap: wrap; margin: 0; }
.dam-event-metrics dd { font-weight: 610; }
.dam-event-content { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin-top: 10px; }
.dam-event-legacy { grid-column: 1 / -1; }
.dam-event-content h4 { color: var(--dam-muted); }
.dam-event [data-result="included"] :is(h4, dd) { color: var(--dam-green); }
.dam-event [data-result="excluded"] :is(h4, dd) { color: var(--dam-clay); }
.dam-event-content ul { margin: 4px 0 0; padding-inline-start: 17px; font-size: 11.5px; overflow-wrap: anywhere; }
.dam-audit-tables { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; align-items: start; }
.dam-table-scroll { max-block-size: 390px; overflow: auto; scrollbar-width: thin; }
.dam-data-table { width: 100%; table-layout: fixed; border-collapse: collapse; font-variant-numeric: tabular-nums; }
.dam-data-table tr > * { padding: 7px 9px; text-align: right; border-block-start: 1px solid var(--dam-line); }
.dam-data-table thead { color: var(--dam-muted); background: var(--dam-soft); font-size: 11.5px; }
.dam-data-table thead th { position: sticky; top: 0; background: var(--dam-soft); z-index: 1; }
.dam-data-table tr > :first-child { width: 49%; padding-inline-start: 16px; text-align: left; }
.dam-data-table tr > :last-child { padding-inline-end: 16px; }
.dam-data-table tbody th { font-weight: 500; }
.dam-data-table tbody th span { display: block; }
.dam-column-sort { color: inherit; border: 0; padding: 0; background: transparent; white-space: nowrap; }
.dam-column-sort span { margin-inline-start: 3px; }
.dam-more { margin: 5px 8px; }
.dam-empty-inline { border: 0; min-height: auto; padding: 8px 16px 17px; }
@container (min-width: 970px) {
  .dam-settings-form { grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; }
  .dam-settings-actions { grid-column: 1 / -1; }
}
.dam-setting-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(120px, .85fr);
  align-items: start;
  gap: 12px;
  padding: 9px 14px;
  border-block-start: 1px solid var(--dam-line);
}
.dam-setting-copy label { font-weight: 610; }
.dam-setting-copy p { margin-top: 3px; }
.dam-setting-field { display: grid; gap: 4px; }
.dam-range { display: flex; align-items: center; gap: 10px; }
.dam-range input { flex: 1; min-width: 35px; accent-color: var(--dam-green); }
.dam-range output { min-width: 60px; text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.dam-setting-source { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 6px; color: var(--dam-muted); font-size: 11px; }
.dam-preset-group { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 7px; padding: 0 16px 12px; }
.dam-preset { display: grid; gap: 2px; padding: 8px 10px; border: 1px solid var(--dam-line); border-radius: 5px; color: var(--dam-ink); background: transparent; text-align: left; }
.dam-preset span + span { color: var(--dam-muted); font-variant-numeric: tabular-nums; font-size: 11px; }
.dam-preset[aria-pressed="true"] { border-color: var(--dam-green); background: var(--dam-selected); }
.dam-settings-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 9px; }
.dam-settings-actions .dam-btn-primary {
  background: var(--dam-green);
  border-color: var(--dam-green);
  color: var(--dam-on-green);
}
.dam-settings-actions .dam-btn-primary:not(:disabled):hover {
  background: color-mix(in srgb, var(--dam-green) 90%, var(--dam-on-green));
}
.dam-settings-actions .dam-btn-primary:disabled {
  background: transparent;
  border-color: var(--dam-line);
  color: var(--dam-muted);
  opacity: 1;
}
.dam-settings-draft { color: var(--dam-green); font-weight: 550; }
.dam-check { margin: 0; width: 15px; height: 15px; accent-color: var(--dam-accent); }
.dam-settings-form .dam-check { accent-color: var(--dam-green); }
.dam-dialog {
  margin: auto;
  box-shadow: 0 14px 48px rgb(0 0 0 / 22%);
  padding: 0;
  background: var(--dam-surface);
  color: var(--dam-ink);
  border: 1px solid var(--dam-line-strong);
  border-radius: 9px;
  width: min(640px, calc(100vw - 30px));
  max-height: calc(100dvh - 30px);
  overscroll-behavior: contain;
}
.dam-dialog::backdrop { background: rgb(16 25 38 / 49%); }
.dam-dialog-wide { width: min(880px, calc(100vw - 30px)); }
.dam-dialog-head, .dam-dialog-actions { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 11px 15px; }
.dam-dialog-head { position: sticky; inset-block-start: 0; z-index: 2; background: var(--dam-surface); border-block-end: 1px solid var(--dam-line); }
.dam-dialog-actions { justify-content: flex-end; border-block-start: 1px solid var(--dam-line); }
.dam-dialog-body { padding: 14px 15px; min-width: 0; overflow-wrap: anywhere; }
.dam-import-list { max-height: min(46vh, 480px); overflow: auto; scrollbar-width: thin; }
.dam-import-group + .dam-import-group { margin-top: 12px; }
.dam-import-group-head, .dam-import-entry, .dam-import-option { display: flex; align-items: center; gap: 9px; cursor: pointer; padding: 8px 7px; }
.dam-import-group-head { background: var(--dam-soft); }
.dam-import-entry { border-block-end: 1px solid var(--dam-line); }
.dam-import-entry > span:nth-child(2), .dam-import-group-head > span { min-width: 0; flex: 1; display: grid; gap: 2px; }
.dam-import-entry small, .dam-import-group-head small { font-size: 11px; color: var(--dam-muted); }
.dam-import-option { margin-top: 7px; }

@container (max-width: 860px) {
  .dam-header { gap: 6px 12px; }
  .dam-tabs { order: 1; flex-basis: 100%; }
  .dam-tab { flex: 1; }
}
@container (max-width: 790px) {
  .dam-audit-tables { grid-template-columns: minmax(0, 1fr); }
}
@container dam-library (max-width: 600px) {
  .dam-library-grid { display: block; height: auto; }
  .dam-record-list { border: 0; border-radius: 8px; display: block; overflow: visible; }
  .dam-project-list { overflow: visible; }
  .dam-inspector { overflow: visible; }
  .dam-library-grid[data-detail="closed"] .dam-inspector, .dam-library-grid[data-detail="open"] .dam-record-list { display: none; }
  .dam-back { display: inline-flex; }
  .dam-library-tools { position: relative; }
  .dam-filter-menu { position: static; }
  .dam-filter-panel { inset-inline-end: 8px; }
  .dam-filter-toggle { padding-inline: 9px; }
}
@container (max-width: 670px) {
  .dam-maintenance, .dam-activity-split { grid-template-columns: minmax(0, 1fr); }
  .dam-maintenance .dam-split-nav { display: flex; flex-wrap: wrap; }
  .dam-event { border-inline-start: 0; border-block-start: 1px solid var(--dam-line); }
}
@container (max-width: 500px) {
  .dam-shell { padding-block-start: 16px; }
  .dam-header h1 { font-size: 22px; }
  .dam-tabs { gap: 1px; }
  .dam-tab { padding-inline: 5px; }
  .dam-inspector { padding: 13px; }
  .dam-header-actions .dam-btn-quiet { width: 32px; overflow: hidden; font-size: 0; gap: 0; }
  .dam-library-tools .dam-index-usage { margin-inline-start: 0; border-color: transparent; }
  .dam-library-tools .dam-index-meter { display: none; }
  .dam-library-tools .dam-search { max-width: none; }
  .dam-section-head, .dam-review-list > li { padding-inline: 11px; }
  .dam-review-list > li { gap: 7px; flex-wrap: wrap; }
  .dam-section-head { flex-wrap: wrap; }
  .dam-chart figcaption > :nth-child(2) { flex-basis: 100%; order: 1; }
  .dam-setting-row { grid-template-columns: minmax(0, 1fr); gap: 7px; }
  .dam-event-content { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 570px) {
  .dam-index-split, .dam-history-split, .dam-reference-fields { grid-template-columns: minmax(0, 1fr); }
  :is(.dam-index-split, .dam-history-split) .dam-split-nav { display: flex; flex-wrap: wrap; }
}
`
