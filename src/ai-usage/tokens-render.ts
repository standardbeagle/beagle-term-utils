// `ai-usage tokens` as text and as a panel. The panel keeps the house rule: a block is a chart or a table, never both.

import { number } from "../lib/formats.ts";
import { html, type Html } from "../lib/html.ts";
import { LIMITS } from "./tokens-probe.ts";
import {
  bandName, cached, contentLines, type Finding, median, pct, promptTokens, type Sum, tokens, TOOL_NAMES, TOOLS, type TokensReport, usd,
} from "./tokens.ts";

const MAX_ROWS = 12;

type Cell = string | number;
interface Table {
  readonly title: string;
  readonly note?: string;
  readonly head: readonly string[];
  readonly rows: readonly (readonly Cell[])[];
  /** How many leading columns are words; the rest are numbers, right-aligned. */
  readonly words: number;
}

function sums(title: string, first: string, xs: readonly Sum[], total: number): Table {
  const row = (s: Sum): Cell[] => [
    s.of === undefined ? s.name : `${s.name} (${s.of})`, s.unpriced === s.calls ? "no price" : usd(s.usd), total === 0 ? "" : pct(s.usd / total),
    tokens(s.calls), tokens(promptTokens(s) / Math.max(1, s.calls)), tokens(promptTokens(s)), pct(cached(s)), tokens(s.output),
  ];
  return { title, head: [first, "cost", "share", "calls", "prompt/call", "prompt", "cached", "output"], rows: xs.slice(0, MAX_ROWS).map(row), words: 1 };
}

function tables(r: TokensReport): Table[] {
  const out = [sums("Providers and models", "model", r.models, r.usd), sums("Projects", "project", r.projects, r.usd)];
  out.push({
    title: "Agents", note: "start: the median first prompt. short: runs of 3 calls or fewer",
    head: ["agent", "cost", "share", "runs", "calls", "start", "short", "short cost"], words: 1,
    rows: r.roles.slice(0, MAX_ROWS).map((s) => [s.name, usd(s.usd), r.usd === 0 ? "" : pct(s.usd / r.usd), s.runs, tokens(s.calls), tokens(median(s.starts)), s.shortRuns, usd(s.shortUsd)]),
  });
  const compacting = TOOLS.flatMap((t) => (r.tools[t] === undefined ? [] : [{ t, v: r.tools[t] }]));
  out.push({
    title: "Compaction", note: "prompt size at the median compaction; saving: had it compacted at that size instead, an estimate",
    head: ["tool", "times", "from", "to", ...LIMITS.map((l) => `at ${tokens(l)}`)], words: 1,
    rows: compacting.map(({ t, v }) => [
      TOOL_NAMES[t], v.compactPre.length, v.compactPre.length === 0 ? "" : tokens(median(v.compactPre)), v.compactPost.length === 0 ? "" : tokens(median(v.compactPost)),
      ...v.whatIf.map((w) => (Math.abs(w.usd) < 1 ? "0" : w.usd < 0 ? `-${usd(-w.usd)}` : usd(w.usd))),
    ]),
  });
  out.push({
    title: "Cache lost", note: "a prompt already paid for, sent again at full price",
    head: ["tool", "waited too long", "", "model changed", "", "prompt changed", ""], words: 1,
    rows: compacting.map(({ t, v }) => [TOOL_NAMES[t], ...(["idle", "model", "changed"] as const).flatMap((c) => (v.rewrites[c].calls === 0 ? ["0", ""] : [`${number(v.rewrites[c].calls)} times`, usd(v.rewrites[c].usd)]))]),
  });
  out.push({
    title: "Costliest runs", head: ["session", "host", "project", "agent", "cost", "calls", "peak", "compactions"], words: 4,
    rows: r.sessions.map((s) => [s.session.slice(0, 8), s.host, s.project, s.role, usd(s.usd), s.calls, tokens(s.peak), s.compactions]),
  });
  if (r.repeated.length > 0) {
    out.push({
      title: "Prompts sent again and again", note: "word for word; what they share could be a file or a skill the agent reads once",
      head: ["project", "host", "in session", "times", "tokens each"], words: 3,
      rows: r.repeated.map((x) => [x.project, x.host, x.session.slice(0, 8), x.times, tokens(x.tokens)]),
    });
  }
  return out.filter((t) => t.rows.length > 0);
}

interface Chart {
  readonly title: string;
  readonly note: string;
  readonly bars: readonly { readonly name: string; readonly usd: number }[];
}

function charts(r: TokensReport): Chart[] {
  return TOOLS.flatMap((t): Chart[] => {
    const v = r.tools[t];
    if (v === undefined || v.promptUsd < Math.max(0.01, r.usd * 0.01)) return [];
    return [
      { title: `${TOOL_NAMES[t]}: what the prompts were made of`, note: `${usd(v.promptUsd)} of prompt, counted every time it was sent`, bars: contentLines(v) },
      { title: `${TOOL_NAMES[t]}: spend by prompt size`, note: "tokens in the prompt of each call", bars: v.bands.map((b, i) => ({ name: bandName(i), usd: b.usd })) },
    ];
  });
}

function amount(f: Finding): string {
  return f.cost === true ? `costs ${usd(f.usd)}` : `up to ${usd(f.usd)}`;
}

export function subText(r: TokensReport): string {
  const bad = r.hosts.filter((h) => h.error !== undefined).length;
  return `${usd(r.usd)} at API list price over ${String(Math.round(r.days * 10) / 10)} days, ${tokens(r.calls)} calls, ${String(r.hosts.length - bad)} of ${String(r.hosts.length)} hosts read`;
}

function notes(r: TokensReport): string[] {
  return [
    "Cost is the vendor's API list price, a common scale: a subscription does not bill it. opencode's own recorded cost is used where it has one.",
    ...(r.unpriced.length > 0 ? [`No price known for ${r.unpriced.join(", ")}: counted in calls and tokens, not in cost.`] : []),
    "agy (Gemini) keeps no token counts on disk, so it is not here.",
    ...r.hosts.flatMap((h) => [...(h.error === undefined ? [] : [`${h.host}: ${h.error}`]), ...h.notes.map((n) => `${h.host}: ${n}`)]),
  ];
}

export function textTable(head: readonly string[], rows: readonly (readonly Cell[])[], words: number): string {
  const all = [head, ...rows].map((r) => r.map(String));
  const widths = head.map((_, i) => Math.max(...all.map((r) => (r[i] ?? "").length)));
  return all.map((r) => `  ${r.map((c, i) => (i < words ? c.padEnd(widths[i] ?? 0) : c.padStart(widths[i] ?? 0))).join("  ").trimEnd()}`).join("\n");
}

export function renderText(r: TokensReport): string {
  const out = [`AI tokens: ${subText(r)}`];
  if (r.findings.length > 0) {
    out.push(`What to change first (up to: an estimated saving. costs: what it costs now, of which part can go)\n${r.findings.map((f, i) => `  ${String(i + 1)}. ${f.title}: ${amount(f)}\n     ${f.why}\n     ${f.change}`).join("\n")}`);
  }
  for (const c of charts(r)) {
    const max = Math.max(...c.bars.map((b) => b.usd), 0.01);
    const wide = Math.max(...c.bars.map((b) => b.name.length));
    out.push(`${c.title} (${c.note})\n${c.bars.map((b) => `  ${b.name.padEnd(wide)}  ${usd(b.usd).padStart(7)}  ${"█".repeat(Math.round((b.usd / max) * 30))}`.trimEnd()).join("\n")}`);
  }
  for (const t of tables(r)) out.push(`${t.title}${t.note === undefined ? "" : ` (${t.note})`}\n${textTable(t.head, t.rows, t.words)}`);
  out.push(notes(r).join("\n"));
  return out.join("\n\n");
}

export const TOKENS_CSS = `
.tok .finds { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 10px; }
.tok .finds li { display: grid; grid-template-columns: minmax(0, 1fr) max-content; column-gap: 14px; }
.tok .finds li > div { grid-column: 1; overflow-wrap: anywhere; }
.tok .finds li > b:last-of-type { grid-column: 2; grid-row: 1; text-align: right; }
.tok .plot { grid-template-columns: fit-content(45%) minmax(0, 1fr) max-content; }
.tok .grp, .tok .axis + .grp { padding-top: 6px; }
.tok .grp > .nm { grid-column: 1; font-weight: normal; } .tok .grp > .meter { grid-column: 2; margin: 0; } .tok .grp > .wv { grid-column: 3; }
.tok .meter > i { background: var(--info); }
.tok .scroll { overflow-x: auto; }
.tok th:first-child, .tok td:first-child { padding-left: 0; }
.tok ul.notes { margin: 0; padding-left: 18px; color: var(--muted); }
`;

function chartHtml(c: Chart): Html {
  const max = Math.max(...c.bars.map((b) => b.usd), 0.01);
  const bar = (b: Chart["bars"][number]): Html => html`<div class="grp"><span class="nm">${b.name}</span>
    <span class="meter"><i style="width:${((b.usd / max) * 100).toFixed(1)}%"></i></span><span class="wv">${usd(b.usd)}</span></div>`;
  return html`<section><h2>${c.title} <span class="muted">${c.note}</span></h2><div class="plot">${c.bars.map(bar)}</div></section>`;
}

function tableHtml(t: Table): Html {
  const cls = (i: number): string => (i < t.words ? "" : "num");
  return html`<section><h2>${t.title}${t.note === undefined ? "" : html` <span class="muted">${t.note}</span>`}</h2><div class="scroll"><table>
    <thead><tr>${t.head.map((h, i) => html`<th class="${cls(i)}">${h}</th>`)}</tr></thead>
    <tbody>${t.rows.map((r) => html`<tr>${r.map((c, i) => html`<td class="${cls(i)}">${c}</td>`)}</tr>`)}</tbody></table></div></section>`;
}

export function renderBody(r: TokensReport): Html {
  const find = (f: Finding): Html => html`<li><b>${f.title}</b><b>${amount(f)}</b><div>${f.why}</div><div class="muted">${f.change}</div></li>`;
  return html`<div class="aiu tok">
    ${r.findings.length === 0 ? "" : html`<section><h2>What to change first <span class="muted">up to: an estimated saving. costs: what it costs now, of which part can go</span></h2><ol class="finds">${r.findings.map(find)}</ol></section>`}
    ${charts(r).map(chartHtml)}
    ${tables(r).map(tableHtml)}
    <section><h2>Notes</h2><ul class="notes">${notes(r).map((n) => html`<li>${n}</li>`)}</ul></section></div>`;
}
