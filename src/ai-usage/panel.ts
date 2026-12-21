// The ai-usage panel: what --open shows in its BeagleTerm frame (page.ts holds the page around it).
//
// Order is the decision's order: what needs attention, which account the next session should use, then every account,
// then the hosts. Three rules hold it together:
// - One grid. "Next session" rows and every usage window share the same columns (label, meter, percent, detail,
//   reset), so meters, numbers and times line up down the whole panel. Under ~540 px the detail and the reset share
//   one line under the meter instead of running off the edge.
// - Colour is state, never decoration. A meter is calm unless it needs action: the paced window takes the account's
//   state (over pace amber; empty or out soon red), any other window goes amber at 75% used and red at 90%, Anthropic's
//   own meter thresholds. Only the clause that needs action is coloured ("~4h to empty"), and a state is always a dot
//   and a word, never colour alone.
// - The pace line ("expected by now") is a tick on the meter and a number in the row's detail.
//
// The words come from words.ts, shared with the status item and its tooltip.

import { actionButton } from "../lib/actions.ts";
import { choose, filterBar, toggle, token } from "../lib/filter.ts";
import { html, type Html, inTime } from "../lib/html.ts";
import { duration } from "../lib/time.ts";
import { rateText } from "./burn.ts";
import { type AccountView, leftOf, TOOL_NAME, TOOL_ORDER, type UsageModel } from "./model.ts";
import { paceReport, utcClock } from "./pace.ts";
import type { Tool, UsageWindow } from "./probe.ts";
import { readingTone } from "./status-line.ts";
import { readingOf, type Reading, shortName, STATE_WORD, whenLine } from "./words.ts";

/** Under this much left an account counts as low for the "only low" filter (the alerts' default). */
const LOW = 10;
/** Anthropic's usage meter: warning from 75% used, critical from 90%. */
const WARN_USED = 75;
const BAD_USED = 90;

type Level = "calm" | "warn" | "bad";

function levelOfUsed(used: number): Level {
  return used >= BAD_USED ? "bad" : used >= WARN_USED ? "warn" : "calm";
}

/** An account's state as a level: the words decide it, as they decide the status item's dot. */
function stateLevel(r: Reading, now: number): Level {
  if (r.error !== undefined) return "bad";
  const t = readingTone(r, now);
  return t === "bad" ? "bad" : t === undefined ? "calm" : "warn";
}

/** The state as a dot and a word ("● over pace"); nothing for an account that is not paced and has no error. */
function stateBadge(r: Reading, now: number): Html {
  if (r.error !== undefined) return html`<span class="state bad"><i></i>not read</span>`;
  if (r.state === undefined) return html``;
  const level = stateLevel(r, now);
  const fine = r.state === STATE_WORD.on || r.state === STATE_WORD.under;
  return html`<span class="state ${level}${fine ? " fine" : ""}"><i></i>${r.state}</span>`;
}

/** A meter of `used` percent, with the pace tick at `expected` when the window is paced. */
function meter(used: number | undefined, level: Level, expected?: number): Html {
  if (used === undefined) return html`<span class="meter none"></span>`;
  const w = Math.round(Math.max(0, Math.min(100, used)));
  const tick = expected === undefined ? "" : html`<b class="tick" style="left:${String(Math.round(Math.max(0, Math.min(100, expected))))}%"></b>`;
  return html`<span class="meter ${level}" role="img" aria-label="${String(w)}% used${expected === undefined ? "" : `, ${String(Math.round(expected))}% expected by now`}"><i style="width:${String(w)}%"></i>${tick}</span>`;
}

function pct(used: number | undefined, level: Level, remaining?: string): Html {
  return used === undefined ? html`<span class="pc">${remaining ?? ""}</span>` : html`<b class="pc ${level}">${String(Math.round(used))}%</b>`;
}

/** The reset as a relative time the page keeps current, with the absolute UTC time on hover. */
function resetCell(at: number | undefined, now: number): Html {
  return at === undefined ? html`<span class="rs"></span>` : html`<span class="rs" title="resets ${utcClock(at)}">${inTime(at, now, "resets ")}</span>`;
}

function windowRow(w: UsageWindow, now: number, paced: Reading | undefined, accountLevel: Level): Html {
  const left = leftOf(w);
  const used = left === undefined ? undefined : 100 - left;
  const level = used === undefined ? "calm" : paced !== undefined ? accountLevel : levelOfUsed(used);
  const expected = paced?.state === STATE_WORD.empty ? undefined : paced?.expectedPct;
  const detail = [
    expected === undefined ? "" : `${String(Math.round(expected))}% expected by now`,
    w.note ?? "",
  ].filter((x) => x !== "");
  const label = w.scope === undefined ? w.name : w.name.replace(/ · week$/, "");
  return html`<div class="row${w.scope === undefined ? "" : " scoped"}">
<span class="lb" title="${w.name}">${label}</span>${meter(used, level, expected)}${pct(used, level, w.remaining)}
<span class="dt">${detail.join(" · ")}</span>${resetCell(w.resetsAt, now)}
</div>`;
}

/** "runner1 win" and "runner1" are one host to filter by. */
function hostOf(place: string): string {
  return token(place.split(" ")[0] ?? place);
}

function placesText(places: readonly string[]): string {
  return [...new Set(places.map((p) => p.split(" ")[0] ?? p))].join(", ");
}

/** The projection clause alone ("~4h to empty, est. Mon 20:15Z"), when it runs out before its reset. */
function projection(r: Reading, now: number): string {
  if (r.emptyAt === undefined || r.state === STATE_WORD.empty) return "";
  return whenLine(r, now).split(" · ")[0] ?? "";
}

function accountBlock(a: AccountView, now: number): Html {
  const r = readingOf(a, now);
  const level = stateLevel(r, now);
  const low = a.leftPct !== undefined && a.leftPct < LOW;
  const soon = projection(r, now);
  const rate = a.burn === undefined ? "" : `${rateText(a.burn)} over the last ${duration(a.burn.spanMs)}`;
  const chip = low && level === "calm" && (a.leftPct ?? 0) > 0 ? html`<span class="chip">${String(Math.round(a.leftPct ?? 0))}% left</span>` : "";
  return html`<div class="acct" id="acct-${token(a.id)}" data-row data-f-host="${[...new Set(a.hosts.map(hostOf))].join(" ")}" data-f-level="${a.leftPct === undefined ? "unknown" : low ? "low" : "ok"}">
<div class="ah"><span class="an" title="${a.label}">${a.label}</span>${a.plan === undefined ? "" : html`<span class="ap">${a.plan}</span>`}${chip}${stateBadge(r, now)}</div>
<div class="as"${rate === "" ? "" : html` title="${rate}"`}>${soon === "" ? "" : html`<span class="soon ${level}">${soon}</span> · `}${placesText(a.hosts)}</div>
${a.error === undefined ? "" : html`<div class="ae">${a.error}</div>`}
${a.windows.map((w) => windowRow(w, now, r.pace !== undefined && w.name === r.window ? r : undefined, level))}
</div>`;
}

/** The account a new session of each tool should use: for Claude the pace pick, for the rest the most left. */
function nextFor(m: UsageModel, tool: Tool, now: number): { a: AccountView; why?: string } | undefined {
  if (tool === "claude") {
    const p = paceReport(m, now);
    const id = p.pick ?? p.fallback;
    const a = m.accounts.find((x) => x.id === id);
    return a === undefined ? undefined : { a, ...(p.pick === undefined ? { why: "if one must start" } : {}) };
  }
  const a = m.accounts
    .filter((x) => x.tool === tool && x.error === undefined && x.leftPct !== undefined)
    .reduce<AccountView | undefined>((b, x) => (b === undefined || (x.leftPct ?? 0) > (b.leftPct ?? 0) ? x : b), undefined);
  return a === undefined ? undefined : { a };
}

/** Tool names short enough for the label column. */
const TOOL_SHORT: Readonly<Record<Tool, string>> = { claude: "Claude", codex: "Codex", agy: "agy", opencode: "opencode" };

function nextRow(m: UsageModel, tool: Tool, now: number): Html {
  const n = nextFor(m, tool, now);
  const b = n?.a.binding;
  if (n === undefined || b === undefined) return html``;
  const r = readingOf(n.a, now);
  const used = 100 - (n.a.leftPct ?? 0);
  const paced = r.pace !== undefined && r.window === b.name;
  const level = paced ? stateLevel(r, now) : levelOfUsed(used);
  const left = n.a.leftPct ?? 0;
  const chip = left > 0 && left < LOW ? html` <span class="chip">${String(Math.round(left))}% left</span>` : "";
  return html`<div class="row nx">
<span class="lb" title="${TOOL_NAME[tool]}">${TOOL_SHORT[tool]}</span>${meter(used, level, paced ? r.expectedPct : undefined)}${pct(used, level)}
<span class="dt"><a class="nn" href="#acct-${token(n.a.id)}" title="${n.a.label}">${shortName(n.a.label)}</a>${chip}${n.why === undefined ? "" : html` <span class="muted">(${n.why})</span>`} ${stateBadge(r, now)} <span class="muted">${b.name}</span></span>${resetCell(b.resetsAt, now)}
</div>`;
}

/** What needs attention, worst first: accounts running out or empty, then hosts not read. Nothing when all is well. */
function attention(m: UsageModel, now: number): Html {
  const items = m.accounts
    .map((a) => ({ a, r: readingOf(a, now) }))
    .filter(({ a, r }) => a.error !== undefined || stateLevel(r, now) !== "calm")
    .map(({ a, r }) => {
      const level = stateLevel(r, now);
      const what = a.error !== undefined ? "not read"
        : r.state === STATE_WORD.empty ? `empty · ${whenLine(r, now)}`
        : projection(r, now) || (r.state ?? "");
      return { level, html: html`<li class="${level}"><i></i><a href="#acct-${token(a.id)}">${shortName(a.label)}</a> <span class="muted">${TOOL_SHORT[a.tool]}</span> <span class="what">${what}</span></li>` };
    })
    .sort((x, y) => (x.level === y.level ? 0 : x.level === "bad" ? -1 : 1))
    .map((x) => x.html);
  const hosts = m.hostErrors.map((e) => html`<li class="bad"><i></i><a href="#hosts">${e.host}</a> <span class="muted">host</span> <span class="what">not read: ${e.error}</span>${actionButton("recheck", "↻", { host: e.host }, undefined, `read ${e.host} again`)}</li>`);
  if (items.length + hosts.length === 0) return html``;
  return html`<section class="attn" role="status" aria-label="Needs attention"><ul>${items}${hosts}</ul></section>`;
}

function hostsBlock(m: UsageModel): Html {
  const chips = m.hosts.map((h) => html`<span class="host${h.error === undefined ? "" : " bad"}" title="${h.error ?? "read"}"><i></i>${h.host}${h.error === undefined ? "" : html` <span class="hx">not read</span>`}${actionButton("recheck", "↻", { host: h.host }, undefined, `read ${h.host} again`)}</span>`);
  const errs = m.hostErrors.map((e) => html`<div class="herr" data-f-host="${token(e.host)}"><b>${e.host}</b> <span>${e.error}</span></div>`);
  return html`<section id="hosts" data-key="hosts"><h2 data-collapse>Hosts<span class="muted">${String(m.hosts.length - m.hostErrors.length)} read${m.hostErrors.length === 0 ? "" : ` · ${String(m.hostErrors.length)} not read`}</span></h2>
<div class="hosts">${chips}</div>${errs}</section>`;
}

/** The panel's contents. */
export function renderPanel(m: UsageModel, now: number): Html {
  const next = TOOL_ORDER.map((t) => nextRow(m, t, now));
  const sections = TOOL_ORDER.map((tool) => {
    const accts = m.accounts.filter((a) => a.tool === tool);
    if (accts.length === 0) return "";
    return html`<section data-key="${tool}" data-f-tool="${tool}"><h2 data-collapse>${TOOL_NAME[tool]}<span class="muted">${String(accts.length)} account${accts.length === 1 ? "" : "s"}</span></h2>
${accts.map((a) => accountBlock(a, now))}</section>`;
  });
  const filters = m.accounts.length === 0 ? "" : filterBar([
    toggle("level", "low", `only under ${String(LOW)}% left`),
    choose("tool", "every tool", m.accounts.map((a) => a.tool)),
    choose("host", "every host", [...m.accounts.flatMap((a) => a.hosts.map(hostOf)), ...m.hostErrors.map((e) => token(e.host))]),
  ]);
  return html`<div class="aiu">
${attention(m, now)}
<section class="next" data-key="next"><h2>Next session<span class="muted">% used of the limit that binds first</span></h2>${next}</section>
${filters}
${sections}
${hostsBlock(m)}
<footer>Bars and percentages show how much of each limit is used. Each host's own sign-ins, read on that host. Expected by now: Claude paced to 5 of 7 days, Codex 7 of 7. Read ${utcClock(m.at)}.</footer>
</div>`;
}

/** The panel's own styles, after the shared ones (html.ts). */
export const PANEL_CSS = `
.app { max-width: 880px; }
.aiu { --calm: light-dark(#66758c, #8796ae); --c1: 7rem; --cm: minmax(120px, 300px); --cp: 3rem; --cr: 8.5rem;
  display: flex; flex-direction: column; gap: 12px; container-type: inline-size; }
.aiu section { border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
.aiu section > h2 { margin: 0; padding: 8px 12px; background: var(--card); border-bottom: 1px solid var(--line); }
.aiu section.collapsed > h2 { border-bottom: 0; }
.aiu a { color: inherit; text-decoration: none; } .aiu a:hover { text-decoration: underline; }

/* the shared row grid: label | meter | percent | detail | reset */
.aiu .row { display: grid; grid-template-columns: var(--c1) var(--cm) var(--cp) minmax(0, 1fr) var(--cr); column-gap: 12px;
  align-items: center; padding: 3px 0; }
.aiu .lb { color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.aiu .pc { text-align: right; font-weight: 600; }
.aiu .pc.calm { color: var(--fg); } .aiu .pc.warn { color: var(--warn); } .aiu .pc.bad { color: var(--bad); }
.aiu .dt { color: var(--muted); min-width: 0; }
.aiu .rs { color: var(--muted); text-align: right; white-space: nowrap; }
.aiu .row.scoped .lb::before { content: "↳ "; }

.aiu .meter { position: relative; height: 6px; border-radius: 3px; background: var(--track); display: block; }
.aiu .meter.none { background: transparent; }
.aiu .meter > i { position: absolute; inset: 0 auto 0 0; border-radius: 3px; background: var(--calm); }
.aiu .meter.warn > i { background: var(--warn); } .aiu .meter.bad > i { background: var(--bad); }
.aiu .meter .tick { position: absolute; top: -3px; bottom: -3px; width: 2px; margin-left: -1px; background: var(--fg);
  border-radius: 1px; box-shadow: 0 0 0 1px var(--bg); }

.aiu .state { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; color: var(--fg); }
.aiu .state > i, .aiu .attn li > i, .aiu .host > i { width: 7px; height: 7px; border-radius: 50%; background: var(--calm); flex: none; }
.aiu .state.fine > i { background: var(--ok); }
.aiu .state.warn { color: var(--warn); } .aiu .state.warn > i { background: var(--warn); }
.aiu .state.bad { color: var(--bad); } .aiu .state.bad > i { background: var(--bad); }

/* needs attention: unboxed, a rule on the left, one line per item */
.aiu .attn { border: 0; border-left: 3px solid var(--bad); border-radius: 0; padding: 2px 0 2px 10px; }
.aiu .attn ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 3px; }
.aiu .attn li { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.aiu .attn li, .aiu .host.bad { color: var(--fg); }
.aiu .attn li a { font-weight: 600; }
.aiu .attn li.bad > i { background: var(--bad); } .aiu .attn li.bad .what { color: var(--bad); }
.aiu .attn li.warn > i { background: var(--warn); } .aiu .attn li.warn .what { color: var(--warn); }

.aiu .nx { padding: 6px 12px; }
.aiu .nx + .nx { border-top: 1px solid var(--line); }
.aiu .nx .lb { color: var(--fg); }
.aiu .nx .dt { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; color: var(--fg); }
.aiu .nn { font-weight: 600; }

.aiu .acct { padding: 8px 12px; }
.aiu .acct + .acct { border-top: 1px solid var(--line); }
.aiu .ah { display: flex; gap: 8px; align-items: baseline; min-width: 0; }
.aiu .an { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.aiu .ap { color: var(--muted); white-space: nowrap; }
.aiu .ah .state { margin-left: auto; }
.aiu .chip { border: 1px solid var(--line); border-radius: 6px; padding: 0 6px; color: var(--muted); white-space: nowrap; }
.aiu .as { color: var(--muted); margin: 1px 0 4px; }
.aiu .soon { font-weight: 600; } .aiu .soon.warn { color: var(--warn); } .aiu .soon.bad { color: var(--bad); }
.aiu .ae { color: var(--bad); margin: 2px 0; }

.aiu .hosts { display: flex; flex-wrap: wrap; gap: 8px; padding: 8px 12px; }
.aiu .host { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--line); border-radius: 6px;
  padding: 1px 2px 1px 8px; }
.aiu .host > i { background: var(--ok); }
.aiu .host.bad { border-color: var(--bad); } .aiu .host.bad > i { background: var(--bad); } .aiu .hx { color: var(--bad); }
.aiu .host button[data-action], .aiu .attn button[data-action] { border: 0; background: transparent; min-width: 22px;
  min-height: 22px; padding: 0; color: var(--muted); }
.aiu .host button[data-action]:hover, .aiu .attn button[data-action]:hover { color: var(--accent); }
.aiu .herr { padding: 0 12px 8px; color: var(--bad); }
.aiu .herr b { color: var(--fg); font-weight: 600; margin-right: 6px; }

/* narrow: label | meter | percent, then detail and reset on one line under the meter */
@container (max-width: 540px) {
  .aiu .row { --c1: 6rem; }
  .aiu .row { grid-template-columns: var(--c1) minmax(0, 1fr) auto var(--cp); row-gap: 1px; }
  .aiu .row > .meter { grid-column: 2 / 4; }
  .aiu .row > .pc { grid-column: 4; }
  .aiu .row > .dt { grid-column: 2; grid-row: 2; font-size: 11.5px; }
  .aiu .row > .rs { grid-column: 3 / 5; grid-row: 2; font-size: 11.5px; }
  .aiu .nx .dt { font-size: 12.5px; }
}
`;
