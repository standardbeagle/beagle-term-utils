// Markup for the panel's own filters (the page script in page.ts acts on it, no round trip): a bar of toggles and
// selects, rows marked with their values (data-f-<name>), and collapsible sections.

import { html, type Html } from "./html.ts";

/** A button that shows only rows whose `name` is `value`; pressed again, it shows all. */
export function toggle(name: string, value: string, label: string): Html {
  return html`<button type="button" data-filter="${name}" data-value="${value}" aria-pressed="false">${label}</button>`;
}

/** A select of the values `name` takes; the first option shows all. Empty when there is nothing to choose between. */
export function choose(name: string, allLabel: string, values: readonly string[]): Html | "" {
  const distinct = [...new Set(values)].sort((a, b) => a.localeCompare(b));
  if (distinct.length < 2) return "";
  return html`<select data-filter="${name}"><option value="">${allLabel}</option>${distinct.map((v) => html`<option value="${v}">${v}</option>`)}</select>`;
}

/** The bar: the controls, a "clear" that shows while a filter is on, and how many rows show. */
export function filterBar(controls: readonly (Html | "")[]): Html {
  return html`<div class="filters">${controls}<button type="button" data-filter-clear hidden>clear filters</button><span class="muted" data-shown></span></div>`;
}

/** A filter value as one token: values are matched by word, so spaces would split them. */
export function token(v: string): string {
  return v.trim().replace(/\s+/g, "_");
}
