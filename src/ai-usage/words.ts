// The one vocabulary every ai-usage surface speaks: the status item, its tooltip, the rich item, `ai-usage pace`, the
// pace alert and the full table. One quantity — what is USED — in the bar and the number alike, and one set of state
// words, so a reader who learns them in one place can read them in every other.
//
//   "86% used"                    the window that decides: a paced account's week, else its tightest window
//   "44% expected by now"         where the budget (pace.ts) puts use at this moment
//   ▰▰▰┃▰▰▱                       the bar: filled cells are what is used, ┃ is the expected mark; fill past it is over
//   "over pace" / "on pace" / "under pace" / "empty" / "pace unknown"
//   "empty in ~4h" / "empty ~Mon 20:15"   a projection at the rate named beside it ("3.3%/h now", "1.3%/h avg"),
//                                          rounded to the quarter hour: an estimate, said as one
//   "in use" / "not in use"       a Claude account's state once the readings tell (forecast.ts): Claude accounts are used
//                                 one at a time, so only the one in use has a time to empty, "~3-6h to empty, then bob",
//                                 and what is expected by now is said once, for all of them together (togetherLine)
//   ┃ expected by now: …                   the legend, said wherever the mark is
//
// Pure: a model in, words out.

import { isExpired, isLimited } from "./probe.ts";
import { dayClock, localInstants } from "../lib/formats.ts";
import { roughly } from "./burn.ts";
import type { LastRead } from "./forecast.ts";
import { bindingWindow, leftOf, TOOL_NAME, type AccountView, type UsageModel } from "./model.ts";
import { paceReport } from "./pace.ts";
import { accountPace, type AccountPace, type ClaudeTogether, type PaceState } from "./pace.ts";

/** The words for a pace state. */
export const STATE_WORD: Readonly<Record<PaceState, string>> = {
  under: "under pace",
  on: "on pace",
  over: "over pace",
  empty: "empty",
  unknown: "pace unknown",
};

/** The words for a Claude account's turn, which take the place of its pace state. */
export const USE_WORD = { now: "in use", idle: "not in use" } as const;

const round = (x: number): string => String(Math.round(x));

/** What one account's numbers say, in the terms every surface uses. */
export interface Facts {
  /** Percent used of the window that decides, when one has a percentage. */
  readonly usedPct?: number;
  /** That window's name ("week", "5h", "Claude models"). */
  readonly window?: string;
  /** Percent at which agents stop using it (config claudeCaps). */
  readonly capPct?: number;
  /** Percent the budget expects used by now (paced only). */
  readonly expectedPct?: number;
  /** "over pace", "empty", …; for an account that is not paced, "empty" or undefined. */
  readonly state?: string;
  /** When it is projected to run empty at its current rate, when that is before its reset. */
  readonly emptyAt?: number;
  /** The range of that estimate, where it has one; no `emptyTo` when at a slower rate it lasts to its reset. */
  readonly emptyFrom?: number;
  readonly emptyTo?: number;
  /** A Claude account's turn: the one in use, or one waiting. */
  readonly use?: "now" | "idle";
  /** The account in use: the one to go to when it is empty. */
  readonly next?: string;
  /** When that one is worth going to, if not before then. */
  readonly nextAt?: number;
  readonly nextFrees?: boolean;
  /** What is known of that one is an earlier reading. */
  readonly nextLastRead?: LastRead;
  readonly resetsAt?: number;
  /** The rate the projection uses, percent an hour, and whether it is the period's average. */
  readonly ratePctPerHour?: number;
  readonly rateIsAverage?: boolean;
}

/** One account as every surface shows it. */
export interface Reading extends Facts {
  readonly account: AccountView;
  /** Present for a paced account (Claude, Codex). */
  readonly pace?: AccountPace;
  /** A shorter window that is full now (a 5 h limit), while the week still has room. */
  readonly blockedBy?: { readonly window: string; readonly resetsAt?: number };
  /** The account cannot be read. */
  readonly error?: string;
  /** No live reading: what was last read, and why (awayLine). */
  readonly away?: string;
}

/** The facts of a paced account's pace, in the reading's terms (for `ai-usage pace` and the alert, which have no view). */
export function paceFacts(p: AccountPace): Facts {
  const w = p.pace;
  if (w === undefined) return { state: STATE_WORD[p.state] };
  const empties = w.dryAt !== undefined && w.dryAt < w.resetsAt && p.state !== "empty";
  return {
    usedPct: w.usedPct,
    window: w.window,
    ...(p.capPct === undefined ? {} : { capPct: p.capPct }),
    // One Claude account's own line says nothing while the work moves from one to the next: they have a line together.
    ...(p.use === undefined ? { expectedPct: w.linePct } : { use: p.use }),
    state: p.use === undefined || p.state === "empty" ? STATE_WORD[p.state] : USE_WORD[p.use],
    ...(empties ? { emptyAt: w.dryAt } : {}),
    ...(empties && w.dryFrom !== undefined ? { emptyFrom: w.dryFrom, ...(w.dryTo === undefined ? {} : { emptyTo: w.dryTo }) } : {}),
    ...(p.next === undefined ? {} : { next: shortName(p.next) }),
    ...(p.nextAt === undefined ? {} : { nextAt: p.nextAt }),
    ...(p.nextFrees === true ? { nextFrees: true } : {}),
    ...(p.nextLastRead === undefined ? {} : { nextLastRead: p.nextLastRead }),
    resetsAt: w.resetsAt,
    ...(w.ratePctPerHour === undefined ? {} : { ratePctPerHour: w.ratePctPerHour, rateIsAverage: w.rateFrom === "period" }),
  };
}

export function readingOf(a: AccountView, now: number): Reading {
  if (a.away !== undefined) return { account: a, away: awayLine(a, now), state: awayWhy(a) };
  if (a.error !== undefined) return { account: a, error: localInstants(errorWords(a.error), now) };
  const full = a.windows.find((w) => leftOf(w) === 0);
  const p = accountPace(a, now);
  if (p?.pace !== undefined) {
    const blockedBy = p.blocked && p.state !== "empty" && full !== undefined
      ? { window: full.name, ...(full.resetsAt === undefined ? {} : { resetsAt: full.resetsAt }) }
      : undefined;
    return { account: a, pace: p, ...paceFacts(p), ...(blockedBy === undefined ? {} : { blockedBy }) };
  }
  // Not paced (agy's pools, opencode providers), or paced with no weekly window that reads: the tightest window.
  const b = a.binding;
  const left = b === undefined ? undefined : leftOf(b);
  if (b === undefined || left === undefined) return { account: a, ...(p === undefined ? {} : { pace: p, state: STATE_WORD.unknown }) };
  const used = 100 - left;
  const burn = a.burn;
  const emptyAt = used < 100 && burn?.verdict === "out" && burn.outAt !== undefined ? burn.outAt : undefined;
  return {
    account: a,
    ...(p === undefined ? {} : { pace: p }),
    usedPct: used,
    window: b.name,
    ...(used >= 100 ? { state: STATE_WORD.empty } : p === undefined ? {} : { state: STATE_WORD.unknown }),
    ...(emptyAt === undefined ? {} : { emptyAt }),
    ...(b.resetsAt === undefined ? {} : { resetsAt: b.resetsAt }),
    ...(burn === undefined || burn.pctPerHour <= 0 ? {} : { ratePctPerHour: burn.pctPerHour }),
  };
}

/** How worrying a reading is, for ordering: the Claude account in use and those over pace (soonest empty first), then on, under, empty, unknown, unpaced. */
function concern(r: Reading): [number, number] {
  const st = r.pace?.state;
  if (r.away !== undefined) return [8, 0];
  if (r.error !== undefined) return [6, 0];
  if (st !== "empty" && r.use !== undefined) return r.use === "now" ? [0, r.emptyAt ?? Infinity] : [3, r.resetsAt ?? Infinity];
  if (st === "over") return [0, r.emptyAt ?? Infinity];
  if (r.pace === undefined && r.emptyAt !== undefined) return [1, r.emptyAt];
  if (st === "on") return [2, r.resetsAt ?? Infinity];
  if (st === "under") return [3, r.resetsAt ?? Infinity];
  if (r.state === STATE_WORD.empty) return [4, r.resetsAt ?? Infinity];
  if (st === "unknown") return [5, 0];
  return [7, -(r.usedPct ?? 0)];
}

/** The account this host's terminals use, for the tool that matters most (Claude, then Codex, …), when it reads. */
export function leadOf(m: UsageModel, now: number): Reading | undefined {
  const here = m.here;
  const readable = m.accounts.filter((a) => a.error === undefined && a.away === undefined);
  const mine = here === undefined ? [] : readable.filter((a) => a.hosts.includes(here));
  for (const tool of ["claude", "codex"] as const) {
    const a = mine.find((x) => x.tool === tool);
    if (a !== undefined) return readingOf(a, now);
  }
  // No sign-in here: the most worrying paced account stands in for it.
  return ordered(m, now).find((r) => r.pace !== undefined && r.usedPct !== undefined);
}

/** Every account, the lead first, then most worrying first. */
export function ordered(m: UsageModel, now: number, lead?: Reading): Reading[] {
  const rs = m.accounts.map((a) => readingOf(a, now)).sort((x, y) => {
    const [a1, a2] = concern(x);
    const [b1, b2] = concern(y);
    return a1 - b1 || a2 - b2 || x.account.label.localeCompare(y.account.label);
  });
  if (lead === undefined) return rs;
  return [...rs.filter((r) => r.account.id === lead.account.id), ...rs.filter((r) => r.account.id !== lead.account.id)];
}

export const AWAY_WORD = "not signed in";

const EXPIRED = /^access token expired ?(\S*?Z)?; no new reading until (.+) next refreshes it$/;
const NO_PLAN = /^no coding plan on this key \(z\.ai: .*\)$/;

/** An account's error for people, its instants still to be put in their zone. What a host said in an older version's words is said the same. */
export function errorWords(error: string): string {
  if (NO_PLAN.test(error)) return "z.ai has no GLM coding plan for this key";
  const m = EXPIRED.exec(error);
  if (m === null) return error;
  const [, at, tool = "its tool"] = m;
  return `the sign-in there lapsed${at === undefined ? "" : ` ${at}`}; it is read again once ${tool} is used with this account, or signed in again`;
}

/** Why an account has no live reading: "not signed in", "sign-in lapsed", … */
export function awayWhy(a: AccountView): string {
  if (a.hosts.length === 0) return a.away?.unsure === true ? "not found on the hosts read" : AWAY_WORD;
  if (a.error === undefined) return "no usage reported now";
  return isExpired(a.error) ? "sign-in lapsed" : isLimited(a.error) ? "usage lookups rate-limited" : "could not be read now";
}

/** Said of an account whose reading is a little old because the provider refuses to be asked again so soon. */
export function heldLine(a: AccountView, now: number): string | undefined {
  if (a.held === undefined) return undefined;
  return `read ${agoRough(a.held.readAt, now)}${isLimited(a.held.error) ? ": usage lookups are rate-limited now, sessions are not" : ""}`;
}

/** The last reading the views quote: the week's, else the tightest window's. */
function lastRead(a: AccountView): { readonly usedPct: number; readonly window: string; readonly resetsAt?: number; readonly readAt: number } | undefined {
  const w = a.windows.find((x) => x.name === "week") ?? bindingWindow(a.windows);
  const readAt = a.away?.readAt;
  if (w?.usedPct === undefined || readAt === undefined) return undefined;
  return { usedPct: w.usedPct, window: w.name, ...(w.resetsAt === undefined ? {} : { resetsAt: w.resetsAt }), readAt };
}

/** "~6h ago". */
export function agoRough(at: number, now: number): string {
  return `${roughly(Math.max(0, now - at))} ago`;
}

/** All there is to say of an account without a live reading: "98% used, last read Tue 15:47 (~6h ago), not signed in ·
 * resets Thu 02:00 (in ~1d)". Past its reset the old number is said as old, and the new one is not guessed. */
export function awayLine(a: AccountView, now: number): string {
  const r = lastRead(a);
  if (r === undefined) return `never read, ${awayWhy(a)}`;
  const reset = r.resetsAt === undefined ? undefined
    : r.resetsAt > now ? `resets ${dayClock(r.resetsAt, now)} (${inRough(r.resetsAt, now)})`
    : `should have reset ${dayClock(r.resetsAt, now)}; not read since`;
  const window = r.window === "week" ? "" : ` (${r.window})`;
  return [`${usedText(r.usedPct)}${window}, last read ${dayClock(r.readAt, now)} (${agoRough(r.readAt, now)}), ${awayWhy(a)}`, reset].filter((x) => x !== undefined).join(" · ");
}

/** The same where a line has little room: "98% used ~6h ago", "98% used before its reset" once that has passed, or
 * "never read". */
export function awayShort(a: AccountView, now: number): string {
  const r = lastRead(a);
  if (r === undefined) return "never read";
  return `${usedText(r.usedPct)} ${r.resetsAt !== undefined && r.resetsAt <= now ? "before its reset" : agoRough(r.readAt, now)}`;
}

/** Between the two, with the reset: "98% used ~6h ago · resets Thu 02:00". */
export function awayBrief(a: AccountView, now: number): string {
  const r = lastRead(a);
  if (r === undefined) return "never read";
  const reset = r.resetsAt === undefined ? "" : ` · ${r.resetsAt > now ? "resets" : "should have reset"} ${dayClock(r.resetsAt, now)}`;
  return `${usedText(r.usedPct)} ${agoRough(r.readAt, now)}${reset}`;
}

/** " (last read ~6h ago)": said wherever an account is named by an earlier reading. */
function byLastRead(l: LastRead | undefined, now: number): string {
  return l === undefined ? "" : l.resetSince === true ? " (not read since its reset)" : ` (last read ${agoRough(l.at, now)})`;
}

/** ", then bob", or ", then bob once it refills Tue 00:00" when no account is worth going to before that. */
export function thenWords(r: Facts, now: number): string {
  if (r.next === undefined) return "";
  return `, then ${r.next}${byLastRead(r.nextLastRead, now)}${r.nextAt === undefined ? "" : ` once it ${r.nextFrees === true ? "frees" : "resets"} ${dayClock(r.nextAt, now)}`}`;
}

/** With no account worth switching to now: which will be first, and when. */
export function waitWords(m: UsageModel, now: number): string | undefined {
  const from = m.claude?.nextFrom;
  if (from === undefined) return undefined;
  // The pick can name a nearly empty account that resets soon: then there is one to switch to.
  const pick = paceReport(m, now).pick;
  if (pick !== undefined && pick !== m.claude?.inUse) return undefined;
  const label = m.claude?.accounts.find((a) => a.id === from.id)?.label;
  return `no account worth switching to until ${label === undefined ? "another" : shortName(label)} ${from.frees === true ? "frees" : "resets"} ${dayClock(from.at, now)} (${inRough(from.at, now)})`;
}

/** "alice@example.com" as "alice": the short form a line has room for. */
export function shortName(label: string): string {
  const at = label.indexOf("@");
  return at > 0 ? label.slice(0, at) : label;
}

export const BAR_CELLS = 6;
export const MARK = "┃";

/** The used share in cells, with the expected mark where the budget puts use now: ▰▰▰┃▰▰▱ is 86% used, 44% expected.
 * Only an empty account fills every cell and only an unused one none, and the mark falls on the side of the fill the
 * numbers do: before the fill's end when more is used than expected, after it when less. */
export function usedBar(usedPct: number, expectedPct?: number, cells: number = BAR_CELLS): string {
  const used = Math.max(0, Math.min(100, usedPct));
  let k = Math.round((used / 100) * cells);
  if (used > 0 && used < 100) k = Math.max(1, Math.min(cells - 1, k));
  let t = -1;
  if (expectedPct !== undefined) {
    const e = Math.max(0, Math.min(100, expectedPct));
    t = Math.round((e / 100) * cells);
    if (used > e) t = Math.min(t, k - 1);
    // Under pace by half a cell or more keeps a visible gap before the tick, so the bar cannot read as on pace.
    else if (used < e) t = Math.max(t, e - used >= 50 / cells ? k + 1 : k);
    t = Math.max(0, Math.min(cells, t));
  }
  let s = "";
  for (let i = 0; i <= cells; i++) {
    if (i === t) s += MARK;
    if (i < cells) s += i < k ? "▰" : "▱";
  }
  return s;
}

/** "86% used". */
export function usedText(usedPct: number): string {
  return `${round(usedPct)}% used`;
}

/** "44% expected by now". */
export function expectedText(expectedPct: number): string {
  return `${round(expectedPct)}% expected by now`;
}

/** " (4% left)" for the account a reader is told to use when little is left, so "96% used" cannot read as calm. */
export function roomText(usedPct: number): string {
  const left = 100 - Math.round(usedPct);
  return left > 0 && left < 15 ? ` (${String(left)}% left)` : "";
}

/** "agents stop at 85%". */
export function capText(capPct: number): string {
  return `agents stop at ${round(capPct)}%`;
}

/** "86% used, 44% expected by now" — or "86% used" with no budget; `picked` adds the room left ("96% used (4% left)"). */
export function usedLine(r: Facts, picked = false): string {
  if (r.usedPct === undefined) return "";
  const used = `${usedText(r.usedPct)}${picked ? roomText(r.usedPct) : ""}${r.capPct === undefined ? "" : `, ${capText(r.capPct)}`}`;
  return r.expectedPct === undefined || r.state === STATE_WORD.empty ? used : `${used}, ${expectedText(r.expectedPct)}`;
}

/** The state of the account to use next: "use bob · not in use" would only say it twice. */
export function pickState(r: Facts): string | undefined {
  return r.use === "idle" ? undefined : r.state;
}

/** "~3-6h", "~8h-1d", or "~4h" where both ends round to the same: a range of durations. */
export function rangeRough(from: number, to: number): string {
  const a = roughly(Math.max(0, from));
  const b = roughly(Math.max(0, to));
  if (a === b) return a;
  return `${a.at(-1) === b.at(-1) ? a.slice(0, -1) : a}-${b.replace("~", "")}`;
}

/** How long until it is empty: "~3-6h" with a range, "~3h+" when it may last to its reset, else "~4h". */
export function emptyRough(r: Facts, now: number): string | undefined {
  if (r.emptyAt === undefined) return undefined;
  if (r.emptyFrom === undefined) return roughly(Math.max(0, r.emptyAt - now));
  return r.emptyTo === undefined ? `${roughly(Math.max(0, r.emptyFrom - now))}+` : rangeRough(r.emptyFrom - now, r.emptyTo - now);
}

/** "~4h to empty" (the item's room), from the projection: a duration to a guess, never the bare state word "empty". */
export function emptyIn(r: Facts, now: number): string | undefined {
  return r.emptyAt === undefined ? undefined : r.emptyAt <= now ? "empty now" : `${emptyRough(r, now) ?? ""} to empty`;
}

/** What all Claude accounts have used together, against their budget: "4 Claude accounts together: 52% used, 44% expected by now". */
export function togetherUsed(t: ClaudeTogether): string {
  return `${t.count === 1 ? "the Claude account" : `${String(t.count)} Claude accounts together`}: ${usedText(t.usedPct)}, ${expectedText(t.linePct)}${togetherProof(t, "not counted")}`;
}

/** " (2 by their last reading; 1 not read since its reset, not counted)": how much of that is not a reading of now.
 * `past` says what became of the ones past their reset: the percentage leaves them out, the forecast takes them as unused. */
function togetherProof(t: ClaudeTogether, past: string): string {
  const its = (n: number): string => (n === 1 ? "its" : "their");
  const parts = [
    t.old === 0 ? undefined : `${String(t.old)} by ${its(t.old)} last reading`,
    t.resetSince === 0 ? undefined : t.resetSince === t.count ? "not read since the reset" : `${String(t.resetSince)} not read since ${its(t.resetSince)} reset, ${past}`,
  ].filter((x) => x !== undefined);
  return parts.length === 0 ? "" : ` (${parts.join("; ")})`;
}

/** How long they last together, against their refills. The slower and the faster end of the range decide how sure it is. */
export function togetherLasts(t: ClaudeTogether, now: number): string {
  const all = t.count === 1 ? "empty" : "all empty";
  const o = t.out;
  if (t.state === "empty") return `${all} now${o === undefined ? "" : `, next refill ${inRough(o.refillAt, now)}`}`;
  if (o === undefined) return "enough for the next 7 days, refills included";
  const refill = `next refill ${o.laterRefill === true ? "after that " : ""}${inRough(o.refillAt, now)}`;
  if (o.at === undefined) return `enough at this rate; ${all} in ${roughly(o.from - now)} if work speeds up`;
  return `${all} in ${o.to === undefined ? `${roughly(o.from - now)}+` : rangeRough(o.from - now, o.to - now)}, ${refill}`;
}

/** The tooltip's shorter line: how long they last, without what they have used. */
export function togetherShort(t: ClaudeTogether, now: number): string {
  return `${String(t.count)} Claude accounts${togetherProof(t, "taken as unused")}: ${togetherLasts(t, now)}`;
}

export function togetherLine(t: ClaudeTogether, now: number): string {
  return `${togetherUsed(t)} · ${togetherLasts(t, now)}`;
}

const QUARTER = 15 * 60_000;

/** "~Mon 20:15": a projection, rounded to the quarter hour so it does not look exact. */
export function estimateClock(at: number, now: number): string {
  return `~${dayClock(Math.round(at / QUARTER) * QUARTER, now)}`;
}

/** "in ~8h" — how long until `at`. */
export function inRough(at: number, now: number): string {
  return `in ${roughly(Math.max(0, at - now))}`;
}

/** "~4h to empty, est. Mon 20:15 · resets in ~5d"; with no projection "resets Tue 00:00 (in ~8h)". */
export function whenLine(r: Facts, now: number): string {
  const reset = r.resetsAt === undefined ? undefined : `resets ${dayClock(r.resetsAt, now)}`;
  if (r.emptyAt !== undefined) {
    const later = r.resetsAt === undefined ? undefined : `resets ${inRough(r.resetsAt, now)}`;
    if (r.emptyFrom !== undefined) return [`${emptyIn(r, now) ?? ""}${thenWords(r, now)}`, later].filter((x) => x !== undefined).join(" · ");
    return [`${emptyIn(r, now) ?? ""}, est. ${estimateClock(r.emptyAt, now).slice(1)}`, later].filter((x) => x !== undefined).join(" · ");
  }
  if (reset === undefined || r.resetsAt === undefined) return "";
  return `${reset} (${inRough(r.resetsAt, now)})`;
}

/** The short form for a line with many accounts: "~4h to empty", else "resets in ~8h". */
export function whenShort(r: Facts, now: number): string | undefined {
  return emptyIn(r, now) ?? (r.resetsAt === undefined ? undefined : `resets ${inRough(r.resetsAt, now)}`);
}

/** "3.3%/h now" (the recent rate) or "1.3%/h avg" (the period's average): which one a projection rests on. */
export function rateWords(r: Facts): string | undefined {
  if (r.ratePctPerHour === undefined || r.ratePctPerHour <= 0) return undefined;
  return `${String(Math.round(r.ratePctPerHour * 10) / 10)}%/h ${r.rateIsAverage === true ? "avg" : "now"}`;
}

/** "5h limit full, frees in ~2h". */
export function blockedWords(r: Reading, now: number): string | undefined {
  const b = r.blockedBy;
  if (b === undefined) return undefined;
  return `${b.window} limit full${b.resetsAt === undefined ? "" : `, frees in ${roughly(Math.max(0, b.resetsAt - now))}`}`;
}

/** "Claude · alice" — the account as a heading. */
export function accountName(r: Reading): string {
  return `${TOOL_NAME[r.account.tool]} ${shortName(r.account.label)}`;
}

/** The legend for the mark and the budget behind it, the same on every surface that draws the mark. */
export const BUDGET = "expected by now: Claude paced to 5 of 7 days, Codex 7 of 7";
export const LEGEND = `${MARK} ${BUDGET}`;
