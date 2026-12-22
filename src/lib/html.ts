// HTML building blocks for the views' panels, and the panel's stylesheet. Colours follow the window's light/dark theme
// through light-dark(), the same palette BeagleTerm's own interview frames use. page.ts holds the page itself.

import { duration, until } from "./time.ts";

export type Tone = "ok" | "info" | "warn" | "bad" | "muted";

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${String(c.codePointAt(0))};`);
}

/** A tagged template whose interpolations are escaped unless they are already `Html`. */
export class Html {
  readonly value: string;
  constructor(value: string) {
    this.value = value;
  }
  toString(): string {
    return this.value;
  }
}

type Part = Html | string | number | undefined | null | false | readonly Part[];

function part(p: Part): string {
  if (p === undefined || p === null || p === false) return "";
  if (p instanceof Html) return p.value;
  if (typeof p === "number") return String(p);
  if (typeof p === "string") return esc(p);
  return p.map(part).join("");
}

export function html(strings: TemplateStringsArray, ...parts: Part[]): Html {
  let out = strings[0] ?? "";
  parts.forEach((p, i) => {
    out += part(p) + (strings[i + 1] ?? "");
  });
  return new Html(out);
}

export const CSS = `
:root {
  color-scheme: light dark;
  /* BeagleTerm's own tokens (global.css: its dark values; light ones chosen for AA on white), under the names the
     window uses, so a frame looks like the window around it. The short names below are what these pages use. */
  --surface-base: light-dark(#ffffff, #1e1e1e); --surface-raised: light-dark(#f5f6f8, #252526);
  --text-primary: light-dark(#1d2025, #d4d4d4); --text-muted: light-dark(#5d6470, #9d9d9d);
  --border: light-dark(#d9dde3, #3e3e42); --accent: light-dark(#245fc4, #569cd6);
  --intent-success: light-dark(#17773f, #22c55e); --intent-info: light-dark(#245fc4, #3b82f6);
  --intent-warning: light-dark(#955800, #eab308); --intent-error: light-dark(#b8323a, #ef4444);
  --bg: var(--surface-base); --fg: var(--text-primary); --muted: var(--text-muted); --line: var(--border);
  --card: var(--surface-raised); --ok: var(--intent-success); --info: var(--intent-info); --warn: var(--intent-warning);
  --bad: var(--intent-error); --track: light-dark(#dfe3ea, #3a3d42);
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 12.5px/1.45 system-ui, sans-serif; }
.app { padding: 8px 12px 12px; display: flex; flex-direction: column; gap: 10px; font-variant-numeric: tabular-nums; }
/* title, subtitle and the actions on one row; the live status under them, so a narrow panel never strands a button */
header { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: baseline; column-gap: 10px; row-gap: 2px; }
header .sub { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#live { grid-column: 1 / -1; grid-row: 2; color: var(--muted); }
#live .glyph { margin-right: 4px; }
header h1 { font-size: 14px; margin: 0; }
.sub, .muted { color: var(--muted); }
.stats { display: flex; gap: 6px; flex-wrap: wrap; }
.stat { background: var(--card); border: 1px solid var(--line); border-radius: 6px; padding: 3px 8px; }
.stat b { font-variant-numeric: tabular-nums; }
section { border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
section > h2 { font-size: 12.5px; margin: 0; padding: 6px 10px; background: var(--card); display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
section > h2 .muted { font-weight: normal; }
table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; }
td, th { padding: 3px 10px; text-align: left; vertical-align: top; border-top: 1px solid var(--line); white-space: nowrap; }
th { color: var(--muted); font-weight: normal; font-size: 11.5px; }
td.wrap { white-space: normal; }
td.num, th.num { text-align: right; }
.dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; vertical-align: 0; }
.pill { display: inline-block; border-radius: 6px; padding: 0 7px; font-size: 11.5px; border: 1px solid currentColor; }
.ok { color: var(--ok); } .info { color: var(--info); } .warn { color: var(--warn); } .bad { color: var(--bad); }
.muted.pill { color: var(--muted); }
.dot.ok { background: var(--ok); } .dot.info { background: var(--info); } .dot.warn { background: var(--warn); }
.dot.bad { background: var(--bad); } .dot.muted { background: var(--muted); }
.bar { width: 140px; height: 8px; border-radius: 4px; background: var(--track); overflow: hidden; display: inline-block; vertical-align: middle; }
.bar > i { display: block; height: 100%; }
.bar > i.ok { background: var(--ok); } .bar > i.warn { background: var(--warn); } .bar > i.bad { background: var(--bad); }
.bar > i.muted { background: var(--muted); }
.err { color: var(--bad); }
.empty { padding: 10px; color: var(--muted); }
footer { color: var(--muted); font-size: 11px; }
#live { font-size: 11.5px; }
.filters { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.filters button, .filters select { font: inherit; font-size: 11.5px; color: var(--fg); background: var(--card);
  border: 1px solid var(--line); border-radius: 6px; padding: 1px 8px; cursor: pointer; }
.filters button[aria-pressed="true"] { background: var(--accent); border-color: var(--accent); color: var(--bg); }
.filters .muted { font-size: 11.5px; }
button[data-action] { font: inherit; font-size: 11.5px; color: var(--fg); background: var(--card);
  border: 1px solid var(--line); border-radius: 6px; padding: 0 7px; cursor: pointer; }
button[data-action]:hover { border-color: var(--accent); }
button[data-action].sent { opacity: .5; }
header .actions { grid-column: 3; grid-row: 1; }
body.inert [data-action] { display: none; }
.confirm { display: flex; gap: 8px; align-items: center; padding: 6px 10px; border: 1px solid var(--bad);
  border-radius: 6px; }
.confirm button { font: inherit; border-radius: 5px; padding: 1px 10px; cursor: pointer; border: 1px solid var(--line);
  background: var(--card); color: var(--fg); }
.confirm button.danger { background: var(--bad); border-color: var(--bad); color: var(--bg); }
#flash:empty, #confirm:empty { display: none; }
[data-collapse] { cursor: pointer; user-select: none; }
[data-collapse]:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
[data-collapse]::before { content: "▾"; color: var(--muted); width: 10px; display: inline-block; }
section.collapsed > [data-collapse]::before { content: "▸"; }
section.collapsed > :not([data-collapse]) { display: none; }
body.old #body { opacity: .55; filter: grayscale(.6); }
`;

export function dot(tone: Tone): Html {
  return html`<span class="dot ${tone}"></span>`;
}

export function pill(text: string, tone: Tone): Html {
  return html`<span class="pill ${tone}">${text}</span>`;
}

/** A bar filled to `fraction` (0..1) of its width. */
export function bar(fraction: number, tone: Tone): Html {
  const pct = Math.round(Math.min(1, Math.max(0, fraction)) * 100);
  return html`<span class="bar"><i class="${tone}" style="width:${pct}%"></i></span>`;
}

/** "waited 3m" now, kept current by the page's own clock (page.ts) between posts. */
export function ago(at: number, now: number, prefix = ""): Html {
  return html`<span data-ago="${at}" data-pre="${prefix}">${prefix}${duration(now - at)}</span>`;
}

/** "resets in 3h" now ("resets now" once past), kept current by the page's clock. */
export function inTime(at: number, now: number, prefix = ""): Html {
  return html`<span data-in="${at}" data-pre="${prefix}">${prefix}${until(at, now)}</span>`;
}
