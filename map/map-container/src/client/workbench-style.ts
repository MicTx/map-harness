/** Styles installed by the workbench alongside the map overlay theme. */
export const WORKBENCH_CSS = `
[data-map-workbench] {
  --workbench-control-size: 32px;
  --workbench-control-fill: var(--dsw-alias-interactive-bg-hover, var(--map-hover));
  --workbench-pressed-fill: var(--dsw-alias-interactive-bg-active, var(--map-hover));
  --workbench-selection-fill: color-mix(in srgb, var(--map-accent) 14%, var(--map-bg));
  font-size: 13px;
  overscroll-behavior: contain;
}
[data-map-workbench] > section + section {
  border-block-start: 1px solid var(--map-border);
  margin-block-start: 10px;
  padding-block-start: 10px;
}
[data-map-workbench] h3 {
  flex-wrap: wrap;
  margin-block: 0 6px;
  font-size: 13px;
  color: var(--map-fg);
}
[data-workbench-meta], [data-workbench-frame], [data-workbench-bin-summary], [data-workbench-brush-summary] {
  color: var(--map-fg-2);
  font-variant-numeric: tabular-nums;
}
[data-workbench-frame] { margin: 0; }
[data-map-workbench] .map-workbench-control {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-inline-size: var(--workbench-control-size);
  min-block-size: var(--workbench-control-size);
  padding: 4px 8px;
  border: 1px solid var(--map-border);
  border-radius: var(--map-radius);
  background: var(--workbench-control-fill);
  color: var(--map-fg);
  font: inherit;
  cursor: pointer;
  touch-action: manipulation;
}
[data-map-workbench] .map-workbench-control svg { inline-size: 16px; block-size: 16px; flex: none; }
[data-map-workbench] .map-workbench-control[aria-pressed="true"],
[data-map-workbench] [data-workbench-play] {
  background: var(--workbench-selection-fill);
  border-color: var(--map-accent);
}
[data-map-workbench] .map-workbench-control[aria-disabled="true"] {
  color: var(--map-fg-4);
  background: transparent;
  cursor: default;
}
@media (hover: hover) {
  [data-map-workbench] .map-workbench-control:hover:not([aria-disabled="true"]):not([aria-pressed="true"]):not([data-workbench-play]) {
    background: var(--workbench-pressed-fill);
  }
}
[data-map-workbench] .map-workbench-control:active:not([aria-disabled="true"]) {
  background: var(--workbench-pressed-fill);
  border-color: var(--map-accent);
}
[data-map-workbench] :is(.map-workbench-control, .map-workbench-range):focus-visible {
  outline: 2px solid var(--map-accent);
  outline-offset: 2px;
}
[data-map-workbench] [data-workbench-timeline-controls] {
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  padding-block: 4px;
}
[data-workbench-transport] { display: flex; gap: 6px; }
[data-map-workbench] .map-workbench-range {
  flex: 1 1 150px;
  min-inline-size: 0;
  min-block-size: var(--workbench-control-size);
  margin: 0;
  accent-color: var(--map-accent);
  cursor: pointer;
}
[data-map-workbench] [data-workbench-bars] {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 82px), 1fr));
  gap: 6px;
  height: auto;
  align-items: stretch;
}
[data-map-workbench] [data-workbench-filter] {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  justify-items: center;
  gap: 3px;
  min-inline-size: 0;
  line-height: 1.35;
  text-align: center;
  overflow-wrap: anywhere;
}
[data-workbench-filter-count] {
  align-self: end;
  font-variant-numeric: tabular-nums;
}
[data-workbench-filter-label] {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
}
[data-workbench-filter-track] {
  position: relative;
  inline-size: min(100%, 28px);
  block-size: 30px;
  background: var(--workbench-pressed-fill);
  border-radius: var(--map-radius-sm);
}
[data-workbench-filter-track]::after {
  content: '';
  position: absolute;
  inset: auto 0 0;
  block-size: var(--map-workbench-fill-height);
  border-radius: inherit;
  background: var(--map-workbench-bar-bg);
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l4, var(--map-border));
}
[data-workbench-bin-summary] {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 12px;
  margin: 6px 0 0;
  padding: 0;
  list-style: none;
}
[data-map-workbench] [data-workbench-brush-summary],
[data-map-workbench] [data-workbench-table-pager] {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-block-start: 6px;
}
[data-map-workbench] [data-workbench-table-pager] {
  justify-content: center;
  gap: 12px;
  padding-block: 3px;
}
[data-map-workbench] [data-workbench-table] table {
  table-layout: fixed;
  font-size: inherit;
  overflow-wrap: anywhere;
}
[data-workbench-table] :is(td, th) { padding-block: 4px; }
[data-map-workbench] [data-workbench-row-select] {
  inline-size: 100%;
  padding-inline: 4px;
  justify-content: flex-start;
  border-color: transparent;
  background: transparent;
  overflow-wrap: anywhere;
  text-align: start;
}
[data-workbench-row-check] {
  display: grid;
  place-items: center;
  flex: none;
  inline-size: 16px;
  block-size: 16px;
  border: 1px solid var(--dsw-alias-border-l4, var(--map-fg-2));
  border-radius: var(--map-radius-sm);
}
[data-map-workbench] [data-workbench-export-button] { min-block-size: var(--workbench-control-size); }
[data-workbench-history] { overflow-wrap: anywhere; }

@media (any-pointer: coarse), (max-width: 420px) {
  [data-map-workbench] { --workbench-control-size: 44px; }
}
`
