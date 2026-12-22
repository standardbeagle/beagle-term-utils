// The ai-usage panel: what --open shows in its BeagleTerm frame (page.ts holds the page around it).
//
// It answers one question, in this order: which account do I use now, and what is about to run out or go to waste.
//
//   Use now        the Claude account `ai-usage pace` picks, with why, and a Switch button where claude-switch exists
//                  (dev-setup's: it signs the machines in to the account, interactively, in a terminal of its own)
//   Heads up       one line each: running out before it refills, empty, allowance that will go unused at its refill,
//                  a one-time reset still unused, and until when it can be used (account-notes.json)
//   Claude         one card per account, side by side where there is room: name, a big % used, a meter with the pace
//                  tick, when it runs out, when it refills (local time), what will go unused, where it is signed in
//                  (a count; the list behind it), and Switch
//   Other tools    the same cards for Codex, agy and opencode; accounts with only a balance share one compact row
//   Hosts and providers  collapsed: every host with a re-read button, hosts asleep by design (config partTime), the
//                  accounts that could not be read and why, and the filters
//
// Cards flow in a grid of equal columns (one column on a phone) and every text may wrap, so nothing runs off the edge
// at any width. Colour is state, never decoration: a state is always a dot and a word. Times are the reader's local
// time (the page converts them; the server's fallback text is UTC). The words come from words.ts, shared with the
// status item, its tooltip, `ai-usage pace` and the alerts.

import { actionButton } from "../lib/actions.ts";
import { choose, filterBar, token } from "../lib/filter.ts";
import { html, type Html, inTime } from "../lib/html.ts";
import { type AccountView, leftOf, TOOL_ORDER, type UsageModel } from "./model.ts";
import { HOLIDAY_RESET_DEADLINE, HOLIDAY_RESET_ENDS, NO_NOTES, type AccountNotes } from "./notes.ts";
import { paceReport, utcClock } from "./pace.ts";
import type { Tool, UsageWindow } from "./probe.ts";
import { hostsText } from "./render.ts";
import { readingTone } from "./status-line.ts";
import { readingOf, type Reading, shortName, STATE_WORD } from "./words.ts";

/** Anthropic's usage meter: warning from 75% used, critical from 90%, for a window that has no pace line. */
const WARN_USED = 75;
const BAD_USED = 90;
/** Allowance that will go unused is worth a heads-up line from this much, when it is lost within a week. */
const WASTE_PCT = 20;
const WASTE_SOON_MS = 7 * 24 * 3_600_000;

type Level = "calm" | "warn" | "bad";

export interface PanelOptions {
  /** One-time resets and other things only the user knows (notes.ts). */
  readonly notes?: AccountNotes;
  /** `claude-switch` is on this host: Claude cards get "Switch to this account". */
  readonly canSwitch?: boolean;
  /** Hosts off by design part of the time (config partTime): not answering is "asleep". */
  readonly partTime?: readonly string[];
}

const PROVIDER: Readonly<Record<Tool, string>> = { claude: "Claude", codex: "Codex", agy: "agy", opencode: "opencode" };

function levelOfUsed(used: number): Level {
  return used >= BAD_USED ? "bad" : used >= WARN_USED ? "warn" : "calm";
}

/** An account's state as a level: the words decide it, as they decide the status item's dot. */
function stateLevel(r: Reading, now: number): Level {
  if (r.error !== undefined) return "bad";
  const t = readingTone(r, now);
  return t === "bad" ? "bad" : t === undefined ? "calm" : "warn";
}

/** The state as a dot and a word ("● over pace"). Green only when fine; a fine account whose allowance is going
 * unused (WASTE_PCT or more at its refill) has the blue dot of the heads-up line that says so. */
function stateBadge(r: Reading, now: number): Html {
  if (r.error !== undefined) return html`<span class="state bad"><i></i>not read</span>`;
  if (r.state === undefined) return html``;
  const level = stateLevel(r, now);
  const fine = r.state === STATE_WORD.on || r.state === STATE_WORD.under;
  const wasting = fine && (unusedAtRefill(r, now)?.pct ?? 0) >= WASTE_PCT;
  return html`<span class="state ${level}${wasting ? " wasting" : fine ? " fine" : ""}"><i></i>${r.state}</span>`;
}

/** A meter of `used` percent, with the pace tick at `expected` when the window is paced. */
function meter(used: number, level: Level, expected?: number, small = false): Html {
  const w = Math.round(Math.max(0, Math.min(100, used)));
  const at = Math.round(Math.max(3, Math.min(97, expected ?? 0)));
  const tick = expected === undefined ? "" : html`<b class="tick" style="left:${String(at)}%" title="pace: ${String(Math.round(expected))}% by now"></b>`;
  return html`<span class="meter ${level}${small ? " sm" : ""}" role="img" aria-label="${String(w)}% used${expected === undefined ? "" : `, ${String(Math.round(expected))}% expected by now`}"><i style="width:${String(w)}%"></i>${tick}</span>`;
}

/** A time in the reader's own time zone ("Fri 18:00"): the page converts it; UTC until it does. */
function localTime(at: number): Html {
  return html`<time data-local="${String(at)}" datetime="${new Date(at).toISOString()}">${utcClock(at)}</time>`;
}

/** An estimate's time, to the hour: a projection is not good to the minute. */
function roughly(at: number): number {
  return Math.round(at / 3_600_000) * 3_600_000;
}

/** "Fri 18:00 · in 3d 2h", the second half kept current by the page. */
function when(at: number, now: number): Html {
  return html`${localTime(at)} <span class="muted">· ${inTime(at, now, "")}</span>`;
}

/** What of the window will be left unused when it refills, at its measured rate. Only an estimate where there is
 * one: a rate measured (words.ts), or a window nobody has touched (nothing used: the rate is zero). Without either
 * the panel says nothing rather than guess from what is left. */
export function unusedAtRefill(r: Reading, now: number): { pct: number; at: number } | undefined {
  if (r.usedPct === undefined || r.resetsAt === undefined || r.emptyAt !== undefined || r.usedPct >= 100 || r.resetsAt <= now) return undefined;
  const rate = r.ratePctPerHour ?? (r.usedPct < 0.5 ? 0 : undefined);
  if (rate === undefined) return undefined;
  const pct = Math.max(0, Math.round(100 - r.usedPct - rate * ((r.resetsAt - now) / 3_600_000)));
  return pct > 0 ? { pct, at: r.resetsAt } : undefined;
}

/** Signed in here, in the default config dir: the account this host's terminals use. */
function inUseHere(a: AccountView, here: string | undefined): boolean {
  return here !== undefined && a.hosts.includes(here);
}

function machinesOf(a: AccountView): string[] {
  return [...new Set(a.hosts.map((h) => h.split(" ")[0] ?? h))];
}

function hostOf(place: string): string {
  return token(place.split(" ")[0] ?? place);
}

function switchButton(a: AccountView, opts: PanelOptions, here: string | undefined, primary = false): Html {
  if (a.tool !== "claude" || opts.canSwitch !== true || inUseHere(a, here)) return html``;
  const b = actionButton("switch", primary ? `Switch to ${shortName(a.label)}` : "Switch to this account", { account: a.label }, undefined, `claude-switch ${a.label}: signs in every Linux machine that has Claude, this one first (one Authorize each, in your browser)`);
  return primary ? html`<div class="primary">${b}</div>` : b;
}

/** The small rows under a card's big number: every other window ("5h session 31%", "Gemini models 3%"). */
function windowLine(w: UsageWindow, now: number): Html {
  const left = leftOf(w);
  if (left === undefined) {
    return w.remaining === undefined ? html`` : html`<div class="wl"><span class="wn">${w.name}</span><b class="wv">${w.remaining}</b><span></span></div>`;
  }
  const used = 100 - left;
  return html`<div class="wl"><span class="wn">${windowName(w.name)}</span>${meter(used, levelOfUsed(used), undefined, true)}<span class="wv">${String(Math.round(used))}%${w.resetsAt === undefined ? "" : html` <span class="muted">· refills ${inTime(w.resetsAt, now, "")}</span>`}</span></div>`;
}

/** A window's name in the panel's words: one word per period, whatever the provider calls it ("weekly" is "week"). */
function windowName(name: string): string {
  return ({ weekly: "week", monthly: "month", daily: "day" } as Readonly<Record<string, string>>)[name] ?? name;
}

/** A balance (pay as you go): what is left, in money, with nothing to pace. */
function balanceOf(a: AccountView): UsageWindow | undefined {
  return a.windows.find((w) => w.remaining !== undefined && leftOf(w) === undefined);
}

/** The pace line in words: what the budget allows used by now ("pace: 44% by now"). */
function paceWords(expected: number): string {
  return `pace: ${String(Math.round(expected))}% by now`;
}

function card(a: AccountView, now: number, m: UsageModel, opts: PanelOptions, picked: boolean): Html {
  const r = readingOf(a, now);
  const level = r.usedPct === undefined ? "calm" : r.pace !== undefined ? stateLevel(r, now) : levelOfUsed(r.usedPct);
  const used = r.usedPct;
  const expected = r.state === STATE_WORD.empty ? undefined : r.expectedPct;
  const waste = unusedAtRefill(r, now);
  const machines = machinesOf(a);
  const others = a.windows.filter((w) => w.name !== r.window && !(used === undefined && w === balanceOf(a)));
  const facts: Html[] = [];
  if (r.emptyAt !== undefined) facts.push(html`<dt>Runs out</dt><dd class="${level}">~${when(roughly(r.emptyAt), now)} <span class="muted">est.</span></dd>`);
  else if (r.state === STATE_WORD.empty) facts.push(html`<dt>Empty</dt><dd class="bad">until it refills</dd>`);
  if (r.resetsAt !== undefined) facts.push(html`<dt>Refills</dt><dd>${when(r.resetsAt, now)}</dd>`);
  if (waste !== undefined) facts.push(html`<dt>Goes unused</dt><dd><b class="${waste.pct >= WASTE_PCT ? "info" : ""}">~${String(waste.pct)}%</b> <span class="muted">est.</span>, at the refill</dd>`);
  const balance = balanceOf(a);
  const big = used === undefined
    ? html`<div class="big"><b>${balance?.remaining ?? "—"}</b><span class="muted">${balance === undefined ? "no usage reported" : balance.name}</span></div>`
    : html`<div class="big"><b>${String(Math.round(used))}%</b><span>used</span>${expected === undefined ? "" : html`<span class="muted exp">${paceWords(expected)}</span>`}</div>
${meter(used, level, expected)}`;
  const here = inUseHere(a, m.here);
  return html`<article class="card${picked ? " picked" : ""}" id="acct-${token(a.id)}" data-row data-f-tool="${a.tool}" data-f-host="${[...new Set(a.hosts.map(hostOf))].join(" ")}">
<header><span class="nm" title="${a.label}">${a.tool === "claude" || shortName(a.label).startsWith(PROVIDER[a.tool]) ? "" : html`<span class="muted">${PROVIDER[a.tool]} </span>`}${shortName(a.label)}</span>${a.plan === undefined ? "" : html`<span class="plan">${a.plan}</span>`}${picked ? html`<span class="tag pick">use now</span>` : ""}${here ? html`<span class="tag">in use here</span>` : ""}${stateBadge(r, now)}</header>
${big}
${r.window === undefined || used === undefined ? "" : html`<div class="muted wnm">${windowName(r.window)}</div>`}
${facts.length === 0 ? "" : html`<dl>${facts.map((f) => html`<div>${f}</div>`)}</dl>`}
${others.length === 0 ? "" : html`<div class="wins">${others.map((w) => windowLine(w, now))}</div>`}
<details class="where"><summary>Signed in on ${String(machines.length)} host${machines.length === 1 ? "" : "s"}</summary><div>${hostsText(a.hosts)}</div></details>
${picked ? "" : switchButton(a, opts, m.here)}
</article>`;
}

/** The Claude account to use now, and why, against the one this host is on. */
function useNow(m: UsageModel, now: number, opts: PanelOptions): Html {
  if (!m.accounts.some((a) => a.tool === "claude")) return html``;
  const p = paceReport(m, now);
  const id = p.pick ?? p.fallback;
  const a = m.accounts.find((x) => x.id === id);
  if (a === undefined) return html`<section class="use bad"><div class="use-h"><span class="eyebrow">Use now · Claude</span><b>No Claude account has room</b></div></section>`;
  const r = readingOf(a, now);
  const cur = m.accounts.find((x) => x.tool === "claude" && x.error === undefined && inUseHere(x, m.here));
  const why = p.pick === undefined
    ? "every Claude account is over its pace; this one is the least over"
    : "of the Claude accounts under their pace, it refills first";
  const lost = unusedAtRefill(r, now);
  // After it: the next by the same rule, room under its pace and the soonest refill.
  const nextAcct = p.accounts
    .filter((x) => x.tool === "claude" && x.id !== a.id && x.roomPct > 0 && !x.blocked)
    .flatMap((x) => m.accounts.filter((y) => y.id === x.id))
    .sort((x, y) => (readingOf(x, now).resetsAt ?? Infinity) - (readingOf(y, now).resetsAt ?? Infinity))[0];
  const onCur = cur === undefined || cur.id === a.id ? html`` : (() => {
    const c = readingOf(cur, now);
    const tail = c.emptyAt !== undefined ? html`; it runs out ~${when(roughly(c.emptyAt), now)} <span class="muted">est.</span>` : c.state === undefined ? html`` : html`, ${c.state}`;
    return html`<div class="use-w">This host${m.here === undefined ? "" : ` (${m.here})`} is on <b>${shortName(cur.label)}</b>${c.usedPct === undefined ? "" : `, ${String(Math.round(c.usedPct))}% used`}${tail}</div>`;
  })();
  return html`<section class="use${p.pick === undefined ? " warn" : ""}">
<div class="use-h"><span class="eyebrow">Use now · Claude</span><b class="use-n" title="${a.label}">${shortName(a.label)}</b>${stateBadge(r, now)}${inUseHere(a, m.here) ? html`<span class="tag">in use here</span>` : ""}</div>
<div class="use-w">${r.usedPct === undefined ? "" : html`<b>${String(Math.round(r.usedPct))}% used</b>`}${r.resetsAt === undefined ? "" : html` · refills ${when(r.resetsAt, now)}`}${lost === undefined ? "" : html` · <b class="info">~${String(lost.pct)}% goes unused</b> <span class="muted">est.</span>, at the refill`}</div>
<div class="use-w">Why: ${why}.${nextAcct === undefined ? "" : html` After it: <b>${shortName(nextAcct.label)}</b>.`}</div>
${onCur}
${switchButton(a, opts, m.here, true)}
</section>`;
}

interface Heads { readonly level: Level | "info"; readonly at: number; readonly line: Html }

/** The accounts whose one-time holiday reset is still unused, until it can no longer be used. From the notes, not from
 * the accounts read: one that is signed in nowhere, or could not be read, loses its reset all the same. */
function holidayResets(m: UsageModel, now: number, opts: PanelOptions): Html {
  if (now >= HOLIDAY_RESET_ENDS) return html``;
  const names = [...(opts.notes?.holidayReset ?? [])].filter(([, state]) => state === "unused").map(([label]) => {
    const a = m.accounts.find((x) => x.tool === "claude" && x.label === label);
    return a === undefined ? html`<b>${shortName(label)}</b> <span class="muted">(not signed in on any host)</span>`
      : a.error !== undefined ? html`<b>${shortName(label)}</b>`
      : html`<a href="#acct-${token(a.id)}">${shortName(label)}</a>`;
  });
  if (names.length === 0) return html``;
  return html`<li data-l="info"><i></i><span>One-time holiday reset not yet used: ${names.map((n, i) => html`${i === 0 ? "" : ", "}${n}`)}; use by ${HOLIDAY_RESET_DEADLINE}, or it's lost</span></li>`;
}

/** Running out, empty, going unused: the most urgent first, soonest first within each. One-time resets still unused
 * close the list in one line, with their deadline. */
function headsUp(m: UsageModel, now: number, opts: PanelOptions): Html {
  const items: Heads[] = [];
  const wasted: { name: Html; pct: number; at: number }[] = [];
  for (const a of m.accounts) {
    if (a.error !== undefined) continue;
    const r = readingOf(a, now);
    const name = html`<a href="#acct-${token(a.id)}">${a.tool === "claude" ? "" : `${PROVIDER[a.tool]} `}${shortName(a.label)}</a>`;
    if (r.emptyAt !== undefined) {
      const level = stateLevel(r, now);
      items.push({ level: level === "calm" ? "warn" : level, at: r.emptyAt, line: html`${name} runs out ~${when(roughly(r.emptyAt), now)} <span class="muted">est.</span>${r.resetsAt === undefined ? "" : html`, before its refill ${localTime(r.resetsAt)}`}` });
    } else if (r.state === STATE_WORD.empty) {
      items.push({ level: "bad", at: r.resetsAt ?? Infinity, line: html`${name} is empty${r.resetsAt === undefined ? "" : html` until ${when(r.resetsAt, now)}`}` });
    }
    const waste = unusedAtRefill(r, now);
    if (waste !== undefined && waste.pct >= WASTE_PCT && waste.at - now <= WASTE_SOON_MS) wasted.push({ name, pct: waste.pct, at: waste.at });
  }
  if (wasted.length > 0) {
    wasted.sort((x, y) => x.at - y.at);
    items.push({ level: "info", at: wasted[0]?.at ?? Infinity, line: html`Goes unused at the current rate <span class="muted">est.</span><span class="waste">${wasted.map((w) => html`<span>${w.name}</span><b>~${String(w.pct)}%</b><span class="muted">at its refill ${localTime(w.at)}</span>`)}</span>` });
  }
  const tail = holidayResets(m, now, opts);
  if (items.length === 0 && tail.value === "") return html``;
  const rank = (l: Heads["level"]): number => (l === "bad" ? 0 : l === "warn" ? 1 : 2);
  items.sort((x, y) => rank(x.level) - rank(y.level) || x.at - y.at);
  return html`<section class="heads" aria-label="Heads up"><h2>Heads up</h2><ul>${items.map((i) => html`<li data-l="${i.level}"><i></i><span>${i.line}</span></li>`)}${tail}</ul></section>`;
}

/** Pay-as-you-go accounts, where a balance is all there is to say: one row for all of them. */
function balances(accounts: readonly AccountView[]): Html {
  if (accounts.length === 0) return html``;
  return html`<div class="balances">${accounts.map((a) => {
    const n = machinesOf(a).length;
    return html`<span class="bal" id="acct-${token(a.id)}" data-row data-f-tool="${a.tool}" data-f-host="${[...new Set(a.hosts.map(hostOf))].join(" ")}"><span class="nm" title="${a.label}"><span class="muted">${PROVIDER[a.tool]} </span>${shortName(a.label)}</span> <b>${balanceOf(a)?.remaining ?? ""}</b> <span class="muted" title="${hostsText(a.hosts)}">balance · ${String(n)} host${n === 1 ? "" : "s"}</span></span>`;
  })}</div>`;
}

/** Collapsed at the bottom: hosts with re-read buttons, the accounts not read and why, and the filters. */
function hostsAndProviders(m: UsageModel, opts: PanelOptions): Html {
  const part = new Set(opts.partTime ?? []);
  const asleep = m.hosts.filter((h) => h.error !== undefined && part.has(h.host));
  const down = m.hosts.filter((h) => h.error !== undefined && !part.has(h.host));
  const unread = m.accounts.filter((a) => a.error !== undefined);
  const chips = m.hosts.map((h) => {
    const kind = h.error === undefined ? "ok" : part.has(h.host) ? "asleep" : "bad";
    return html`<span class="host ${kind}" title="${kind === "asleep" ? "asleep by design" : h.error ?? "read"}"><i></i>${h.host}${kind === "asleep" ? html` <span class="muted">asleep</span>` : kind === "bad" ? html` <span class="hx">not read</span>` : ""}${actionButton("recheck", "↻", { host: h.host }, undefined, `read ${h.host} again`)}</span>`;
  });
  const summary = [
    `${String(m.hosts.length - down.length - asleep.length)} hosts read`,
    asleep.length === 0 ? "" : `${String(asleep.length)} asleep`,
    down.length === 0 ? "" : `${String(down.length)} not read`,
    unread.length === 0 ? "" : `${String(unread.length)} account${unread.length === 1 ? "" : "s"} not read`,
  ].filter((x) => x !== "").join(" · ");
  const filters = m.accounts.length === 0 ? "" : filterBar([
    choose("tool", "every tool", m.accounts.map((a) => a.tool)),
    choose("host", "every host", m.accounts.flatMap((a) => a.hosts.map(hostOf))),
  ]);
  return html`<details class="more" id="hosts"><summary>Hosts and providers <span class="muted">${summary}</span></summary>
<div class="hosts">${chips}</div>
${down.map((h) => html`<div class="note bad"><b>${h.host}</b> ${h.error ?? ""}</div>`)}
${asleep.map((h) => html`<div class="note"><b>${h.host}</b> <span class="muted">asleep by design (runs part of the time); not an error</span></div>`)}
${unread.map((a) => html`<div class="note"><b>${PROVIDER[a.tool]} ${shortName(a.label)}</b>${a.plan === undefined ? "" : html` <span class="muted">${a.plan}</span>`} <span class="muted">${a.error ?? ""}</span></div>`)}
${filters}
</details>`;
}

/** The panel's contents. */
export function renderPanel(m: UsageModel, now: number, opts: PanelOptions = {}): Html {
  const o: PanelOptions = { notes: NO_NOTES, ...opts };
  const p = m.accounts.some((a) => a.tool === "claude") ? paceReport(m, now) : undefined;
  const pick = p?.pick ?? p?.fallback;
  const readable = m.accounts.filter((a) => a.error === undefined);
  // The pick first, then the one in use here, then by refill, soonest first: the order the decision reads in.
  const refill = (a: AccountView): number => readingOf(a, now).resetsAt ?? Infinity;
  const rank = (a: AccountView): number => (a.id === pick ? 0 : inUseHere(a, m.here) ? 1 : 2);
  const claude = readable.filter((a) => a.tool === "claude").sort((x, y) => rank(x) - rank(y) || refill(x) - refill(y));
  const rest = TOOL_ORDER.filter((t) => t !== "claude").flatMap((t) => readable.filter((a) => a.tool === t));
  const balanceOnly = (a: AccountView): boolean => readingOf(a, now).usedPct === undefined && balanceOf(a) !== undefined;
  const metered = rest.filter((a) => !balanceOnly(a));
  return html`<div class="aiu">
${useNow(m, now, o)}
${headsUp(m, now, o)}
<p class="legend"><span class="meter sample" aria-hidden="true"><i style="width:40%"></i><b class="tick" style="left:60%"></b></span> bar: used · tick: pace, what the budget allows by now (Claude spreads a week over 5 days, Codex over 7) · est.: at the current rate</p>
${claude.length === 0 ? "" : html`<section class="tool" data-key="claude"><h2>Claude <span class="muted">${String(claude.length)} account${claude.length === 1 ? "" : "s"}</span></h2><div class="cards claude">${claude.map((a) => card(a, now, m, o, a.id === pick))}</div></section>`}
${rest.length === 0 ? "" : html`<section class="tool" data-key="others"><h2>Other tools</h2>${metered.length === 0 ? "" : html`<div class="cards">${metered.map((a) => card(a, now, m, o, false))}</div>`}${balances(rest.filter(balanceOnly))}</section>`}
${hostsAndProviders(m, o)}
<footer>Each host's own sign-ins, read on that host at ${localTime(m.at)}. Times are your local time.</footer>
</div>`;
}

/** The panel's own styles, after the shared ones (html.ts). Only BeagleTerm's tokens; flow layout, no positioning
 * tricks: cards in a grid of equal columns that drops to one column, and every text free to wrap. */
export const PANEL_CSS = `
.app header .sub { white-space: normal; overflow: visible; text-overflow: clip; }
.aiu { --calm: var(--muted); display: flex; flex-direction: column; gap: 14px; min-width: 0; }
.aiu a { color: inherit; text-decoration: none; } .aiu a:hover { text-decoration: underline; }
.aiu section { border: 0; border-radius: 0; overflow: visible; }
.aiu section > h2 { background: none; padding: 0; }
.aiu h2 { font-size: 12.5px; margin: 0 0 8px; display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
.aiu h2 .muted { font-weight: normal; }
.aiu .state { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
.aiu .state > i, .aiu .heads li > i, .aiu .host > i { width: 8px; height: 8px; border-radius: 50%; background: var(--muted); flex: none; }
.aiu .state.fine > i { background: var(--ok); } .aiu .state.wasting > i { background: var(--info); }
.aiu .waste { display: grid; grid-template-columns: max-content max-content minmax(0, 1fr); column-gap: 8px; margin-top: 2px; }
.aiu .waste > b { color: var(--info); text-align: right; }
.aiu .use-w b.info { color: var(--info); }
.aiu .state.warn { color: var(--warn); } .aiu .state.warn > i { background: var(--warn); }
.aiu .state.bad { color: var(--bad); } .aiu .state.bad > i { background: var(--bad); }
.aiu .tag { font-size: 11px; border: 1px solid var(--line); border-radius: 6px; padding: 0 6px; color: var(--muted); white-space: nowrap; }
.aiu .tag.pick { border-color: var(--ok); color: var(--ok); }
.aiu button[data-action="switch"] { align-self: flex-start; padding: 2px 10px; }
.aiu .primary button[data-action="switch"] { background: light-dark(#17773f, #1b7a43); border-color: transparent; color: #fff; font-weight: 600; padding: 4px 14px; }
.aiu .legend { margin: 0; color: var(--muted); font-size: 11.5px; overflow-wrap: anywhere; }
.aiu .meter.sample { display: inline-block; width: 44px; height: 6px; vertical-align: middle; margin-right: 4px; }

/* use now */
.aiu .use { background: var(--card); border: 1px solid var(--line); border-left: 3px solid var(--ok); border-radius: 8px;
  padding: 10px 14px; display: flex; flex-direction: column; gap: 4px; }
.aiu .use.warn { border-left-color: var(--warn); } .aiu .use.bad { border-left-color: var(--bad); }
.aiu .use-h { display: flex; gap: 10px; align-items: baseline; flex-wrap: wrap; }
.aiu .eyebrow { color: var(--muted); font-size: 11px; text-transform: uppercase; letter-spacing: .04em; }
.aiu .use-n { font-size: 18px; overflow-wrap: anywhere; }
.aiu .use-w { color: var(--muted); overflow-wrap: anywhere; }

/* heads up */
.aiu .heads ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
.aiu .heads li { display: flex; gap: 8px; align-items: baseline; min-width: 0; }
.aiu .heads li > i { position: relative; top: -1px; }
.aiu .heads li > span { min-width: 0; overflow-wrap: anywhere; }
.aiu .heads li a { font-weight: 600; }
.aiu .heads li[data-l="bad"] > i { background: var(--bad); } .aiu .heads li[data-l="warn"] > i { background: var(--warn); }
.aiu .heads li[data-l="info"] > i { background: var(--info); }

/* cards */
.aiu .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 280px), 1fr)); gap: 10px; align-items: start; }
/* The Claude accounts are compared with each other: 4, 2 or 1 to a row, never 3 + 1. */
.aiu section[data-key="claude"] { container-type: inline-size; }
.aiu .cards.claude { grid-template-columns: 1fr; }
@container (min-width: 540px) { .aiu .cards.claude { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@container (min-width: 1100px) { .aiu .cards.claude { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
.aiu .card { border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; display: flex; flex-direction: column;
  gap: 6px; min-width: 0; background: var(--bg); }
.aiu .card.picked { border-color: var(--ok); }
.aiu .card > header { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; min-width: 0; }
.aiu .nm { font-weight: 600; overflow-wrap: anywhere; min-width: 0; }
.aiu .plan { color: var(--muted); }
.aiu .card > header .state { margin-left: auto; }
.aiu .card > header .tag { align-self: center; }
.aiu .big { display: flex; gap: 6px; align-items: baseline; flex-wrap: wrap; }
.aiu .big > b { font-size: 26px; line-height: 1.1; font-weight: 650; }
.aiu .big .exp { margin-left: auto; }
.aiu .wnm { font-size: 11.5px; margin-top: -2px; }
.aiu dl { margin: 0; display: grid; grid-template-columns: auto minmax(0, 1fr); column-gap: 10px; row-gap: 2px; }
.aiu dl > div { display: contents; }
.aiu dt { color: var(--muted); } .aiu dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
.aiu dd b.info { color: var(--info); font-weight: 600; } .aiu dd.warn { color: var(--warn); } .aiu dd.bad { color: var(--bad); } .aiu dd.info { color: var(--info); }
.aiu .wins { display: flex; flex-direction: column; gap: 3px; border-top: 1px solid var(--line); padding-top: 6px; }
.aiu .wins { font-size: 11.5px; }
.aiu .wl { display: grid; grid-template-columns: max-content minmax(24px, 1fr) max-content; column-gap: 8px; align-items: center; }
.aiu .wn { color: var(--muted); white-space: nowrap; } .aiu .wv { text-align: right; white-space: nowrap; }
.aiu .where summary { color: var(--muted); cursor: pointer; font-size: 11.5px; }
.aiu .where > div { color: var(--muted); font-size: 11.5px; overflow-wrap: anywhere; padding-top: 2px; }

/* balances: one compact row */
.aiu .balances { border: 1px solid var(--line); border-radius: 8px; padding: 6px 12px; display: flex; flex-wrap: wrap; gap: 4px 28px; }
.aiu .cards + .balances { margin-top: 10px; }
.aiu .bal { overflow-wrap: anywhere; } .aiu .bal[hidden] { display: none; }

/* meters: used fills, the tick is the pace line */
.aiu .meter { position: relative; height: 8px; border-radius: 4px; background: var(--track); display: block; }
.aiu .meter.sm { height: 5px; }
.aiu .meter > i { position: absolute; inset: 0 auto 0 0; border-radius: inherit; background: var(--calm); }
.aiu .meter.warn > i { background: var(--warn); } .aiu .meter.bad > i { background: var(--bad); }
.aiu .meter .tick { position: absolute; top: -4px; bottom: -4px; width: 3px; margin-left: -1.5px; background: var(--fg);
  border-radius: 1px; box-shadow: 0 0 0 2px var(--bg); z-index: 1; }

/* hosts and providers */
.aiu .more { border: 1px solid var(--line); border-radius: 8px; padding: 6px 12px; }
.aiu .more > summary { cursor: pointer; font-weight: 600; }
.aiu .more > summary .muted { font-weight: normal; margin-left: 6px; }
.aiu .more[open] > summary { margin-bottom: 8px; }
.aiu .hosts { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 6px; }
.aiu .host { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--line); border-radius: 6px; padding: 1px 2px 1px 8px; }
.aiu .host.ok > i { background: var(--ok); } .aiu .host.bad { border-color: var(--bad); } .aiu .host.bad > i { background: var(--bad); }
.aiu .hx { color: var(--bad); }
.aiu .host button[data-action] { border: 0; background: transparent; min-width: 24px; min-height: 24px; padding: 0; color: var(--muted); }
.aiu .host button[data-action]:hover { color: var(--accent); }
.aiu .note { padding: 2px 0; overflow-wrap: anywhere; } .aiu .note.bad { color: var(--bad); }
.aiu .note b { color: var(--fg); font-weight: 600; margin-right: 4px; }
.aiu .more .filters { margin-top: 8px; }

/* a finger, or a phone's width: every control at least 44px high */
@media (pointer: coarse), (max-width: 480px) {
  .app button[data-action], .aiu .filters button, .aiu .filters select, .aiu .primary button[data-action="switch"] { min-height: 44px; min-width: 44px; padding: 4px 14px; font-size: 13px; }
  .aiu .host button[data-action] { min-height: 44px; min-width: 44px; padding: 0; }
  .aiu .where summary, .aiu .more > summary { padding: 13px 0; }
  .aiu .more { padding-block: 0; }
}
`;
