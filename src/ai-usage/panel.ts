// The ai-usage panel: what --open shows in its BeagleTerm frame (page.ts holds the page around it).
//
// It answers one question, in this order: which account do I use now, and what is about to run out or go to waste.
//
//   Use now        the Claude account `ai-usage pace` picks, with why, and a Switch button where claude-switch exists
//                  (dev-setup's: it signs the machines in to the account, interactively, in a terminal of its own);
//                  and how long all Claude accounts last together (forecast.ts)
//   Heads up       one line each: running out before it refills, empty, allowance that will go unused at its refill,
//                  a one-time reset still unused, and until when it can be used (account-notes.json)
//   Used           the chart: every account's windows as bars on one 0-100% scale, with the pace tick. Names, bars and
//                  the % at each bar's end; no sentences
//   Details        the table: the same accounts in the same order, in words. State, when it runs out and refills (local
//                  time), what will go unused, where it is signed in, and Switch; no bars. Accounts with only a
//                  balance share one compact row under it
//   Hosts and providers  collapsed: every host with a re-read button, hosts asleep by design (config partTime), the
//                  accounts that could not be read and why, and the filters
//
// Graph and text never share a block: a fact is a bar in the chart or words in the table. The table folds into one
// block per account where it is narrow, and every text may wrap, so nothing runs off the edge
// at any width. Colour is state, never decoration: a state is always a dot and a word. Times are the reader's local
// time (the page converts them; until it does they are in this host's). The words come from words.ts, shared with the
// status item, its tooltip, `ai-usage pace` and the alerts.

import { actionButton } from "../lib/actions.ts";
import { choose, filterBar, token } from "../lib/filter.ts";
import { dayClock, splitInstants } from "../lib/formats.ts";
import { html, type Html, inTime } from "../lib/html.ts";
import { isGone } from "./away.ts";
import { type AccountView, leftOf, TOOL_ORDER, type UsageModel } from "./model.ts";
import { HOLIDAY_RESET_ENDS, NO_NOTES, type AccountNotes } from "./notes.ts";
import { anyRead, worthUsing, claudeTogether, paceReport, type PaceReport } from "./pace.ts";
import type { Tool, UsageWindow } from "./probe.ts";
import { hostsText } from "./render.ts";
import { readingTone } from "./status-line.ts";
import { awayLine, errorWords, heldLine, thenWords, waitWords, emptyRough, readingOf, type Reading, shortName, STATE_WORD, togetherLasts, togetherUsed, USE_WORD } from "./words.ts";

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
  const fine = r.state === STATE_WORD.on || r.state === STATE_WORD.under || r.state === USE_WORD.now;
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

/** A time in the reader's own time zone ("Fri 18:00"): the page converts it; this host's until it does. */
function localTime(at: number, now: number): Html {
  return html`<time data-local="${String(at)}" datetime="${new Date(at).toISOString()}">${dayClock(at, now)}</time>`;
}

/** Words that name these instants (words.ts says each with dayClock), with the times made the reader's own. */
function timed(words: string, ats: readonly (number | undefined)[], now: number): Html {
  const [at, ...rest] = ats;
  if (ats.length === 0) return html`${words}`;
  if (at === undefined) return timed(words, rest, now);
  const said = dayClock(at, now);
  const i = words.indexOf(said);
  return i < 0 ? timed(words, rest, now) : html`${timed(words.slice(0, i), rest, now)}${localTime(at, now)}${timed(words.slice(i + said.length), rest, now)}`;
}

/** An estimate's time, to the hour: a projection is not good to the minute. */
function roughly(at: number): number {
  return Math.round(at / 3_600_000) * 3_600_000;
}

/** "Fri 18:00 · in 3d 2h", the second half kept current by the page. */
function when(at: number, now: number): Html {
  return html`${localTime(at, now)} <span class="muted">· ${inTime(at, now, "")}</span>`;
}

/** What of the window will be left unused when it refills, at its measured rate. Only an estimate where there is
 * one: a rate measured (words.ts), or a window nobody has touched (nothing used: the rate is zero). Without either
 * the panel says nothing rather than guess from what is left. */
export function unusedAtRefill(r: Reading, now: number): { pct: number; at: number } | undefined {
  // A Claude account's comes from the forecast for all of them: one waiting has no rate, but its turn may come.
  const use = r.account.use;
  if (use !== undefined && r.window === "week") return use.unusedPct === undefined || r.resetsAt === undefined ? undefined : { pct: use.unusedPct, at: r.resetsAt };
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
  const b = actionButton("switch", primary ? `Switch to ${shortName(a.label)}` : "Switch", { account: a.label }, undefined, `claude-switch ${a.label}: signs in every Linux machine that has Claude, this one first (one Authorize each, in your browser)`);
  return primary ? html`<div class="primary">${b}</div>` : b;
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

function isBalanceOnly(a: AccountView, now: number): boolean {
  return readingOf(a, now).usedPct === undefined && balanceOf(a) !== undefined;
}

/** What the filters match a row on, in the chart and in the table alike. */
function filterValues(a: AccountView): Html {
  return html`data-f-tool="${a.tool}" data-f-host="${[...new Set(a.hosts.map(hostOf))].join(" ")}"`;
}

function nameOf(a: AccountView): Html {
  const n = shortName(a.label);
  return html`<span class="nm" title="${a.label}">${a.tool === "claude" || n.startsWith(PROVIDER[a.tool]) ? "" : html`<span class="muted">${PROVIDER[a.tool]} </span>`}${n}</span>`;
}

/** An account in the chart: its name, then a bar per window, the one that binds first on top. */
function chartGroup(a: AccountView, now: number): Html {
  const r = readingOf(a, now);
  const bar = (name: string, used: number, level: Level, expected?: number, small = false): Html =>
    html`<span class="wn">${windowName(name)}</span>${meter(used, level, expected, small)}<b class="wv">${String(Math.round(used))}%</b>`;
  const lead = r.usedPct === undefined ? "" : bar(r.window ?? "", r.usedPct, r.pace !== undefined ? stateLevel(r, now) : levelOfUsed(r.usedPct), r.state === STATE_WORD.empty ? undefined : r.expectedPct);
  const others = a.windows.flatMap((w) => {
    const left = leftOf(w);
    return w.name === r.window || left === undefined ? [] : [bar(w.name, 100 - left, levelOfUsed(100 - left), undefined, true)];
  });
  return html`<div class="grp" data-row="again" ${filterValues(a)}>${nameOf(a)}${lead}${others}</div>`;
}

/** The Claude accounts together, whose budget is one: the row that has their pace tick. */
function togetherGroup(m: UsageModel, now: number): Html {
  const t = claudeTogether(m, now);
  if (t === undefined || t.count < 2) return html``;
  const level: Level = t.state === "empty" ? "bad" : t.state === "over" ? "warn" : "calm";
  return html`<div class="grp all" data-row="again" data-f-tool="claude" data-f-host="${[...new Set(m.accounts.filter((a) => a.tool === "claude").flatMap((a) => a.hosts.map(hostOf)))].join(" ")}"><span class="nm">all Claude</span><span class="wn">week</span>${meter(t.usedPct, level, t.linePct)}<b class="wv">${String(Math.round(t.usedPct))}%</b></div>`;
}

/** Every window of every account as a bar on one scale. */
function chart(accounts: readonly AccountView[], m: UsageModel, now: number): Html {
  const drawn = accounts.filter((a) => a.windows.some((w) => leftOf(w) !== undefined));
  if (drawn.length === 0) return html``;
  return html`<section class="chart" data-key="chart"><h2>Used <span class="muted key"><span><i class="k-bar"></i>used</span><span title="what the budget allows by now: Claude spreads a week over 5 days, Codex over 7"><i class="k-tick"></i>pace by now</span></span></h2>
<div class="plot"><div class="axis" aria-hidden="true"><span>0</span><span>50</span><span>100%</span></div>${togetherGroup(m, now)}${drawn.map((a) => chartGroup(a, now))}</div></section>`;
}

/** A table cell; its heading goes with it (data-h) for the narrow layout, where the head row is gone. */
function cell(heading: string, content: Html | undefined): Html {
  return content === undefined ? html`<td class="none"></td>` : html`<td data-h="${heading}">${content}</td>`;
}

/** An account in the table: everything about it that is words. */
function detailRow(a: AccountView, now: number, m: UsageModel, opts: PanelOptions, picked: boolean): Html {
  const r = readingOf(a, now);
  const waste = unusedAtRefill(r, now);
  const machines = machinesOf(a).length;
  const extra = balanceOf(a);
  // The other windows' refills, except one that refills with the main window.
  const also = a.windows.filter((w) => w.name !== r.window && w.resetsAt !== undefined && (r.resetsAt === undefined || Math.abs(w.resetsAt - r.resetsAt) > 3_600_000));
  const state = r.state !== undefined ? html`${stateBadge(r, now)}${r.expectedPct === undefined || r.state === STATE_WORD.empty ? "" : html`<div class="muted">${paceWords(r.expectedPct)}</div>`}`
    : r.usedPct === undefined && extra === undefined ? html`<span class="muted">no usage reported</span>` : undefined;
  const refills = r.resetsAt === undefined && also.length === 0 ? undefined
    : html`${r.resetsAt === undefined ? "" : when(r.resetsAt, now)}${also.map((w) => html`<div class="muted">${windowName(w.name)}: ${inTime(w.resetsAt ?? now, now, "")}</div>`)}`;
  const sw = picked ? html`` : switchButton(a, opts, m.here);
  return html`<tr id="acct-${token(a.id)}" data-row ${filterValues(a)}>
<th scope="row">${nameOf(a)}${a.plan === undefined ? "" : html` <span class="plan">${a.plan}</span>`}${picked ? html` <span class="tag pick">use now</span>` : ""}${inUseHere(a, m.here) ? html` <span class="tag">signed in here</span>` : ""}${extra === undefined ? "" : html`<div class="muted">${extra.name} ${extra.remaining}</div>`}</th>
${cell("State", a.held === undefined ? state : html`${state ?? ""}<div class="muted">${heldLine(a, now) ?? ""}</div>`)}
${cell("Runs out", r.emptyAt === undefined ? undefined : r.emptyFrom !== undefined ? html`<span class="${stateLevel(r, now)}">in ${emptyRough(r, now)}</span>${r.next === undefined ? "" : html` <span class="muted">· ${timed(thenWords(r, now).slice(2), [r.nextAt], now)}</span>`}` : html`<span class="${stateLevel(r, now)}">~${localTime(roughly(r.emptyAt), now)}</span> <span class="muted">· ${inTime(roughly(r.emptyAt), now, "")}</span>`)}
${cell("Refills", refills)}
${cell("Goes unused", waste === undefined ? undefined : html`<span class="${waste.pct >= WASTE_PCT ? "info" : ""}">~${String(waste.pct)}%</span>`)}
${cell("Signed in", html`<details class="where"><summary>${String(machines)} host${machines === 1 ? "" : "s"}</summary><div>${hostsText(a.hosts)}</div></details>`)}
${sw.value === "" ? html`<td class="none"></td>` : html`<td class="act">${sw}</td>`}
</tr>`;
}

/** How long the Claude accounts last together, with what they have used. */
function togetherWords(p: PaceReport, now: number): Html {
  const t = p.claude;
  if (t === undefined) return html``;
  const away = t.count - t.signedIn;
  return html`<div class="use-w"><b>${togetherUsed(t)}</b>${away === 0 ? "" : ` (${String(away)} signed in nowhere now)`}: ${togetherLasts(t, now)} <span class="muted">est.</span></div>`;
}

/** The Claude account to use now, and why, against the one this host is on. */
function useNow(m: UsageModel, now: number, opts: PanelOptions): Html {
  if (!m.accounts.some((a) => a.tool === "claude")) return html``;
  const p = paceReport(m, now);
  const id = p.pick ?? p.fallback;
  const a = m.accounts.find((x) => x.id === id);
  const wait = waitWords(m, now);
  if (a === undefined) return html`<section class="use bad"><div class="use-h"><span class="eyebrow">Use now · Claude</span><b>No Claude account has ${anyRead(p) ? "room" : "a live reading"}</b></div>
${wait === undefined ? "" : html`<div class="use-w">${timed(wait, [m.claude?.nextFrom?.at], now)}</div>`}
${togetherWords(p, now)}</section>`;
  const r = readingOf(a, now);
  const cur = m.accounts.find((x) => x.tool === "claude" && x.error === undefined && inUseHere(x, m.here));
  const why = p.pick === undefined
    ? "every Claude account is over its pace; this one is the least over"
    : p.byOrder === true ? "the first in your order with room under its pace"
    : "of the Claude accounts under their pace, it refills first";
  const lost = unusedAtRefill(r, now);
  // After it: the next by the same rule, room under its pace, then your order, then the soonest refill.
  const place = (x: AccountView): number => x.rank ?? Number.MAX_SAFE_INTEGER;
  const nextAcct = worthUsing(p.accounts.filter((x) => x.tool === "claude" && x.id !== a.id))
    .filter((x) => x.roomPct > 0)
    .flatMap((x) => m.accounts.filter((y) => y.id === x.id))
    .sort((x, y) => place(x) - place(y) || (readingOf(x, now).resetsAt ?? Infinity) - (readingOf(y, now).resetsAt ?? Infinity))[0];
  const onCur = cur === undefined || cur.id === a.id ? html`` : (() => {
    const c = readingOf(cur, now);
    const tail = c.emptyFrom !== undefined ? html`; it runs out in ${emptyRough(c, now)} <span class="muted">est.</span>`
      : c.emptyAt !== undefined ? html`; it runs out ~${when(roughly(c.emptyAt), now)} <span class="muted">est.</span>` : c.state === undefined ? html`` : html`, ${c.state}`;
    return html`<div class="use-w">This host${m.here === undefined ? "" : ` (${m.here})`} is on <b>${shortName(cur.label)}</b>${c.usedPct === undefined ? "" : `, ${String(Math.round(c.usedPct))}% used`}${tail}</div>`;
  })();
  const together = togetherWords(p, now);
  return html`<section class="use${p.pick === undefined ? " warn" : ""}">
<div class="use-h"><span class="eyebrow">Use now · Claude</span><b class="use-n" title="${a.label}">${shortName(a.label)}</b>${stateBadge(r, now)}${inUseHere(a, m.here) ? html`<span class="tag">signed in here</span>` : ""}</div>
<div class="use-w">${r.usedPct === undefined ? "" : html`<b>${String(Math.round(r.usedPct))}% used</b>`}${r.resetsAt === undefined ? "" : html` · refills ${when(r.resetsAt, now)}`}${lost === undefined ? "" : html` · <b class="info">~${String(lost.pct)}% goes unused</b> <span class="muted">est.</span>, at the refill`}</div>
<div class="use-w">Why: ${why}.${nextAcct === undefined ? "" : html` After it: <b>${shortName(nextAcct.label)}</b>.`}</div>
${onCur}
${together}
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
    return a === undefined || isGone(a) ? html`<b>${shortName(label)}</b> <span class="muted">(not signed in on any host)</span>`
      : a.error !== undefined ? html`<b>${shortName(label)}</b>`
      : html`<a href="#acct-${token(a.id)}">${shortName(label)}</a>`;
  });
  if (names.length === 0) return html``;
  return html`<li data-l="info"><i></i><span>One-time holiday reset not yet used: ${names.map((n, i) => html`${i === 0 ? "" : ", "}${n}`)}; use by ${localTime(HOLIDAY_RESET_ENDS - 60_000, now)}, or it's lost</span></li>`;
}

/** Running out, empty, going unused: the most urgent first, soonest first within each. One-time resets still unused
 * close the list in one line, with their deadline. */
function headsUp(m: UsageModel, now: number, opts: PanelOptions): Html {
  const items: Heads[] = [];
  const wasted: { name: Html; pct: number; at: number }[] = [];
  for (const a of m.accounts) {
    if (a.error !== undefined || a.away !== undefined) continue;
    const r = readingOf(a, now);
    const name = html`<a href="#acct-${token(a.id)}">${a.tool === "claude" ? "" : `${PROVIDER[a.tool]} `}${shortName(a.label)}</a>`;
    if (r.emptyAt !== undefined) {
      const level = stateLevel(r, now);
      if (r.emptyFrom !== undefined) {
        items.push({ level: level === "calm" ? "warn" : level, at: r.emptyAt, line: html`${name} runs out in ${emptyRough(r, now)} <span class="muted">est.</span>${r.next === undefined ? "" : timed(thenWords(r, now), [r.nextAt], now)}` });
        continue;
      }
      items.push({ level: level === "calm" ? "warn" : level, at: r.emptyAt, line: html`${name} runs out ~${when(roughly(r.emptyAt), now)} <span class="muted">est.</span>${r.resetsAt === undefined ? "" : html`, before its refill ${localTime(r.resetsAt, now)}`}` });
    } else if (r.state === STATE_WORD.empty) {
      items.push({ level: "bad", at: r.resetsAt ?? Infinity, line: html`${name} is empty${r.resetsAt === undefined ? "" : html` until ${when(r.resetsAt, now)}`}` });
    }
    const waste = unusedAtRefill(r, now);
    if (waste !== undefined && waste.pct >= WASTE_PCT && waste.at - now <= WASTE_SOON_MS) wasted.push({ name, pct: waste.pct, at: waste.at });
  }
  if (wasted.length > 0) {
    wasted.sort((x, y) => x.at - y.at);
    items.push({ level: "info", at: wasted[0]?.at ?? Infinity, line: html`Goes unused at the current rate <span class="muted">est.</span><span class="waste">${wasted.map((w) => html`<span>${w.name}</span><b>~${String(w.pct)}%</b><span class="muted">at its refill ${localTime(w.at, now)}</span>`)}</span>` });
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
function hostsAndProviders(m: UsageModel, now: number, opts: PanelOptions): Html {
  const part = new Set(opts.partTime ?? []);
  const asleep = m.hosts.filter((h) => h.error !== undefined && part.has(h.host));
  const down = m.hosts.filter((h) => h.error !== undefined && !part.has(h.host));
  // Places on hosts that were read: their chip is "read", so they get a note of their own.
  const places = m.hostErrors.filter((e) => !m.hosts.some((h) => h.host === e.host && h.error !== undefined));
  const unread = m.accounts.filter((a) => a.error !== undefined);
  const chips = m.hosts.map((h) => {
    const kind = h.error === undefined ? "ok" : part.has(h.host) ? "asleep" : "bad";
    return html`<span class="host ${kind}" title="${kind === "asleep" ? "asleep by design" : h.error ?? "read"}"><i></i>${h.host}${kind === "asleep" ? html` <span class="muted">asleep</span>` : kind === "bad" ? html` <span class="hx">not read</span>` : ""}${actionButton("recheck", "↻", { host: h.host }, undefined, `read ${h.host} again`)}</span>`;
  });
  const summary = [
    `${String(m.hosts.length - down.length - asleep.length)} hosts read`,
    asleep.length === 0 ? "" : `${String(asleep.length)} asleep`,
    down.length === 0 ? "" : `${String(down.length)} not read`,
    places.length === 0 ? "" : `sign-ins not read in ${String(places.length)} place${places.length === 1 ? "" : "s"}`,
    unread.length === 0 ? "" : `${String(unread.length)} account${unread.length === 1 ? "" : "s"} not read`,
  ].filter((x) => x !== "").join(" · ");
  const filters = m.accounts.length === 0 ? "" : filterBar([
    choose("tool", "every tool", m.accounts.map((a) => a.tool)),
    choose("host", "every host", m.accounts.flatMap((a) => a.hosts.map(hostOf))),
  ]);
  return html`<details class="more" id="hosts"><summary>Hosts and providers <span class="muted">${summary}</span></summary>
<div class="hosts">${chips}</div>
${[...down, ...places].map((h) => html`<div class="note bad"><b>${h.host}</b> ${h.error ?? ""}</div>`)}
${asleep.map((h) => html`<div class="note"><b>${h.host}</b> <span class="muted">asleep by design (runs part of the time); not an error</span></div>`)}
${unread.map((a) => html`<div class="note"><b>${PROVIDER[a.tool]} ${shortName(a.label)}</b>${a.plan === undefined ? "" : html` <span class="muted">${a.plan}</span>`} <span class="muted">${splitInstants(errorWords(a.error ?? "")).map((s) => typeof s === "number" ? localTime(s, now) : html`${s}`)}</span></div>`)}
${filters}
</details>`;
}

/** The accounts signed in nowhere, with what was last read of each. */
function noLiveReading(m: UsageModel, now: number, opts: PanelOptions): Html {
  const away = m.accounts.filter((a) => a.away !== undefined);
  if (away.length === 0) return html``;
  return html`<section class="away" data-key="away"><h2>No live reading</h2>${away.map((a) => html`<div class="note" id="acct-${token(a.id)}" data-row ${filterValues(a)}>${nameOf(a)} <span class="muted">${timed(awayLine(a, now), [a.away?.readAt, ...a.windows.map((w) => w.resetsAt)], now)}</span> ${switchButton(a, opts, m.here)}</div>`)}</section>`;
}

/** The panel's contents. */
export function renderPanel(m: UsageModel, now: number, opts: PanelOptions = {}): Html {
  const o: PanelOptions = { notes: NO_NOTES, ...opts };
  const p = m.accounts.some((a) => a.tool === "claude") ? paceReport(m, now) : undefined;
  const pick = p?.pick ?? p?.fallback;
  const readable = m.accounts.filter((a) => a.error === undefined && a.away === undefined);
  // The pick first, then the one in use here, then by refill, soonest first: the order the decision reads in.
  const refill = (a: AccountView): number => readingOf(a, now).resetsAt ?? Infinity;
  const rank = (a: AccountView): number => (a.id === pick ? 0 : inUseHere(a, m.here) ? 1 : 2);
  const claude = readable.filter((a) => a.tool === "claude").sort((x, y) => rank(x) - rank(y) || refill(x) - refill(y));
  const rest = TOOL_ORDER.filter((t) => t !== "claude").flatMap((t) => readable.filter((a) => a.tool === t));
  const metered = [...claude, ...rest.filter((a) => !isBalanceOnly(a, now))];
  return html`<div class="aiu">
${useNow(m, now, o)}
${headsUp(m, now, o)}
${chart(metered, m, now)}
${readable.length === 0 ? "" : html`<section class="details" data-key="details"><h2>Details <span class="muted">runs out and goes unused: estimates, at the current rate</span></h2>
${metered.length === 0 ? "" : html`<table><thead><tr><th scope="col">Account</th><th scope="col">State</th><th scope="col">Runs out</th><th scope="col">Refills</th><th scope="col">Goes unused</th><th scope="col">Signed in</th><td></td></tr></thead><tbody>${metered.map((a) => detailRow(a, now, m, o, a.id === pick))}</tbody></table>`}${balances(rest.filter((a) => isBalanceOnly(a, now)))}</section>`}
${noLiveReading(m, now, o)}
${hostsAndProviders(m, now, o)}
<footer>Each host's own sign-ins, read on that host at ${localTime(m.at, now)}. Times are your local time.</footer>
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

/* the chart: one grid for every account, so all bars share their left edge, their length and their scale */
.aiu .key { display: inline-flex; gap: 14px; margin-left: auto; font-size: 11.5px; }
.aiu .key > span { display: inline-flex; align-items: center; gap: 5px; }
.aiu .key i { display: inline-block; } .aiu .k-bar { width: 16px; height: 8px; border-radius: 4px; background: var(--calm); }
.aiu .k-tick { width: 3px; height: 14px; border-radius: 1px; background: var(--fg); }
.aiu .plot { display: grid; grid-template-columns: fit-content(34%) fit-content(28%) minmax(0, 1fr) max-content; column-gap: 12px;
  background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 8px 14px 12px; }
.aiu .grp, .aiu .axis { display: grid; grid-column: 1 / -1; grid-template-columns: subgrid; align-items: center; row-gap: 6px; }
.aiu .grp { padding-top: 14px; } .aiu .axis + .grp { padding-top: 6px; } .aiu .grp[hidden] { display: none; }
.aiu .grp > .nm { grid-column: 1; } .aiu .grp > .wn { grid-column: 2; } .aiu .grp > .meter { grid-column: 3; }
.aiu .grp > .wv { grid-column: 4; text-align: right; font-weight: 600; }
.aiu .axis { color: var(--muted); font-size: 11px; }
.aiu .axis > span { grid-column: 3; grid-row: 1; justify-self: start; } .aiu .axis > span:nth-child(2) { justify-self: center; }
.aiu .axis > span:nth-child(3) { justify-self: end; }
.aiu .nm { font-weight: 600; overflow-wrap: anywhere; min-width: 0; } .aiu .nm .muted, .aiu .plan { font-weight: normal; }
.aiu .wn { color: var(--muted); overflow-wrap: anywhere; min-width: 0; }
/* narrow: the name on a line of its own, so the bars keep most of the width */
.aiu .chart { container-type: inline-size; }
@container (max-width: 559px) {
  .aiu .plot { grid-template-columns: 0 fit-content(34%) minmax(0, 1fr) max-content; column-gap: 0; }
  .aiu .grp > .nm { grid-column: 1 / -1; } .aiu .grp { row-gap: 4px; } .aiu .grp > .meter { margin: 0 10px; } .aiu .axis > span { margin: 0 10px; }
}

/* the details: text only, a table where there is room and a block per account where there is not */
.aiu .details { container-type: inline-size; }
.aiu .details th, .aiu .details td { padding: 7px 14px 7px 0; white-space: normal; }
.aiu .details td .muted, .aiu .details time { white-space: nowrap; }
.aiu .details thead th, .aiu .details thead td { border-top: 0; padding-block: 0 4px; white-space: nowrap; }
.aiu .details tbody th { color: var(--fg); font-size: inherit; }
.aiu .details td:last-child { padding-right: 0; text-align: right; }
.aiu .plan { color: var(--muted); }
.aiu .where summary { cursor: pointer; white-space: nowrap; }
.aiu .where > div { color: var(--muted); overflow-wrap: anywhere; padding-top: 2px; }
@container (max-width: 719px) {
  .aiu .details table, .aiu .details tbody { display: block; } .aiu .details thead { display: none; }
  .aiu .details tr { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 6px 14px; padding: 10px 0; border-top: 1px solid var(--line); }
  .aiu .details tr[hidden], .aiu .details td.none { display: none; }
  .aiu .details th, .aiu .details td, .aiu .details td:last-child { border: 0; padding: 0; text-align: left; }
  .aiu .details tbody th, .aiu .details td.act { grid-column: 1 / -1; }
  .aiu .details td[data-h]::before { content: attr(data-h); display: block; color: var(--muted); font-size: 11.5px; }
}

/* balances: one compact row */
.aiu .balances { border: 1px solid var(--line); border-radius: 8px; padding: 6px 12px; display: flex; flex-wrap: wrap; gap: 4px 28px; }
.aiu table + .balances { margin-top: 10px; }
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
  .aiu .more > summary { padding: 13px 0; } .aiu .where summary { padding: 13px 0; margin: -13px 0; }
  .aiu .more { padding-block: 0; }
}
`;
