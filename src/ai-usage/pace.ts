// Pace: whether each paced account is using its weekly quota at the rate its budget allows, when it runs dry at the rate
// it is going, and which Claude account a new session should use. Pure: the model (model.ts, with burn.ts's rates) in,
// a report out. The alert (alerts.ts) and `ai-usage pace` read this one report; neither decides anything of its own.
//
// The budget, per tool (PACE_SHARE):
//   claude  a weekly window is paced to last 5/7 of its week (120 h of 168, 0.83% an hour). Several accounts whose
//           weeks start at different times then cover the whole day between them.
//   codex   paced to last the whole week (168 h, 0.6% an hour).
// Other tools are not paced: their windows are short (agy's 5 h pools) or they are billed by use.
//
// For a weekly window that resets at R, its period began at R - 7 d, and its deadline is the period's start plus the
// share of the week (claude: the 5/7 point; codex: the reset). The pace line at time t is the share of the quota the
// budget allows used by then: 100 * (t - start) / (deadline - start), at most 100. Past the deadline the line is 100:
// what is left may all be used before the reset (use it or lose it).
//
// The projection is the recent rate (burn.ts) when the readings give one for that window, else the period's average
// (used / time since the period began). Never a guess: with neither, nothing is projected.
//
// Claude's accounts are used one after another, so their projection is forecast.ts's: the one in use now gets the rate
// of all Claude work and the time it runs empty, the ones waiting get none, and one budget line covers them together
// (claudeTogether). The pace line of each account still decides which one a new session should use.

import { localInstants, timesIn } from "../lib/formats.ts";
import { type Burn } from "./burn.ts";
import { type LastRead, NEARLY_EMPTY_PCT } from "./forecast.ts";
import { type AccountUse, leftOf, type AccountView, type UsageModel } from "./model.ts";
import type { Tool, UsageWindow } from "./probe.ts";
import { awayLine, BUDGET, paceFacts, pickState, rateWords, STATE_WORD, togetherLine, usedLine, whenLine } from "./words.ts";

const H = 3_600_000;
export const WEEK_MS = 168 * H;

/** The share of its week a paced tool's weekly quota should last. */
export const PACE_SHARE: Readonly<Partial<Record<Tool, number>>> = { claude: 5 / 7, codex: 1 };

/** Within this many points of the pace line an account is on pace. */
export const ON_PACE_BAND = 5;

/** An over-pace alert goes up when the projected run-dry is at least this long before the deadline (a projection a few
 * minutes early is noise). */
export const EARLY_BY_MS = H;

export type PaceState = "under" | "on" | "over" | "empty" | "unknown";

export interface WindowPace {
  readonly window: string;
  readonly usedPct: number;
  readonly resetsAt: number;
  readonly periodStart: number;
  /** When the budget allows the quota to be used up: the 5/7 point (claude) or the reset (codex). */
  readonly deadline: number;
  /** Percent the budget allows used by now. */
  readonly linePct: number;
  /** usedPct - linePct: positive is ahead of the budget. */
  readonly deltaPct: number;
  /** The budget as a rate, percent of the account an hour. */
  readonly targetPctPerHour: number;
  /** The rate the projection uses, and where it comes from. */
  readonly ratePctPerHour?: number;
  readonly rateFrom?: "recent" | "period";
  /** When it runs dry at that rate (absent with no rate, or a rate of 0 or less). */
  readonly dryAt?: number;
  /** The range that time is given with, where the projection has one; no `dryTo` when a slower rate lasts to the reset. */
  readonly dryFrom?: number;
  readonly dryTo?: number;
  /** It runs dry before its deadline, at that rate. */
  readonly drysEarly: boolean;
}

export interface AccountPace {
  readonly id: string;
  readonly tool: Tool;
  readonly label: string;
  readonly hosts: readonly string[];
  readonly state: PaceState;
  /** Claude, with enough readings: "now" for the account the work goes to, "idle" for one waiting its turn. */
  readonly use?: "now" | "idle";
  /** The account in use: the name of the one to go to after it. */
  readonly next?: string;
  /** When `next` is worth going to, if not before then. */
  readonly nextAt?: number;
  /** `nextAt` is its 5 h limit freeing, not its week resetting. */
  readonly nextFrees?: boolean;
  /** What is known of `next` is an earlier reading, not one of now. */
  readonly nextLastRead?: LastRead;
  /** The paced window furthest ahead of its line (absent: state unknown). */
  readonly pace?: WindowPace;
  /** Agents take it for empty at this percentage of its week (config claudeCaps); the person's own sessions do not. */
  readonly capPct?: number;
  /** Every window with a reading, the short ones included: the pace is the week's, but any one of them stops the account. */
  readonly windows: readonly { readonly name: string; readonly usedPct: number; readonly resetsAt?: number }[];
  /** linePct - usedPct when positive: how much may be used now and still be on the budget. 0 with none. */
  readonly roomPct: number;
  /** A window (a 5 h one, say) is used up: nothing can run on it now, whatever its week says. */
  readonly blocked: boolean;
  /** Why it is unknown. */
  readonly why?: string;
}

export interface PaceReport {
  readonly at: number;
  readonly accounts: readonly AccountPace[];
  /** The Claude account a new session should use: the one that resets soonest and still has room under its pace. */
  readonly pick?: string;
  /** With no pick: the one to use if a Claude session must start anyway (soonest reset with any quota left). */
  readonly fallback?: string;
  /** No Claude account has room under its pace: routine work goes elsewhere (docs/pace.md). */
  readonly overPace: boolean;
  /** The pick is not under its pace: it has far more room than the nearly empty one that is. */
  readonly roomier?: boolean;
  /** The choice followed the user's own order (config claudeOrder), not the soonest reset. */
  readonly byOrder?: boolean;
  /** All Claude accounts as one budget, with how long they last; absent with too few readings. */
  readonly claude?: ClaudeTogether;
}

/** The Claude accounts taken as one: they are used one after another, so the week's budget is theirs together. */
export interface ClaudeTogether {
  /** How many accounts it counts, and how many of those are signed in on some host now. */
  readonly count: number;
  readonly signedIn: number;
  /** How many are counted by an earlier reading of the week they are in, for want of a live one. */
  readonly old: number;
  /** How many have reset since they were last read: what they have used is not known, so the two means leave them out
   * (unless nothing else is left). */
  readonly resetSince: number;
  /** The mean of the accounts, each counted alike. */
  readonly usedPct: number;
  /** The mean of their pace lines: percent the budget allows used by now. */
  readonly linePct: number;
  readonly state: PaceState;
  /** When all are empty at once within a week: `at` absent when only a faster rate gets there, `to` when a slower one
   * does not. `refillAt` ends it; `laterRefill` when other accounts refill before that. */
  readonly out?: { readonly from: number; readonly at?: number; readonly to?: number; readonly refillAt: number; readonly laterRefill?: true };
}

function isWeekly(w: UsageWindow): boolean {
  return w.name === "week" || w.name.startsWith("week ");
}

/** The pace of one weekly window, or undefined without a percentage and a reset. */
export function windowPace(w: UsageWindow, share: number, now: number, burn: Burn | undefined, burnWindow: string | undefined, use?: AccountUse): WindowPace | undefined {
  if (w.usedPct === undefined || w.resetsAt === undefined) return undefined;
  const periodStart = w.resetsAt - WEEK_MS;
  const deadline = periodStart + share * WEEK_MS;
  const span = deadline - periodStart;
  const linePct = Math.max(0, Math.min(100, (100 * (now - periodStart)) / span));
  const usedPct = Math.max(0, Math.min(100, w.usedPct));
  const left = 100 - usedPct;
  const elapsedH = (now - periodStart) / H;
  // An account waiting its turn has no rate of its own; the one in use has the rate of all the work.
  const pooled = use !== undefined && w.name === "week";
  const rate: { ratePctPerHour: number; rateFrom: "recent" | "period" } | undefined =
    use?.now === false ? undefined
      : pooled ? (use.pctPerHour === undefined ? undefined : { ratePctPerHour: use.pctPerHour, rateFrom: "recent" })
      : burn !== undefined && burnWindow === w.name ? { ratePctPerHour: burn.pctPerHour, rateFrom: "recent" }
      : elapsedH >= 1 ? { ratePctPerHour: usedPct / elapsedH, rateFrom: "period" } : undefined;
  const ratePctPerHour = rate?.ratePctPerHour;
  const dryAt = left <= 0 ? now : pooled ? use.emptyAt?.at : ratePctPerHour !== undefined && ratePctPerHour > 0 ? now + (left / ratePctPerHour) * H : undefined;
  return {
    window: w.name,
    usedPct,
    resetsAt: w.resetsAt,
    periodStart,
    deadline,
    linePct,
    deltaPct: usedPct - linePct,
    targetPctPerHour: 100 / (span / H),
    ...rate,
    ...(dryAt === undefined ? {} : { dryAt }),
    ...(pooled && left > 0 && use.emptyAt !== undefined ? { dryFrom: use.emptyAt.from, ...(use.emptyAt.to === undefined ? {} : { dryTo: use.emptyAt.to }) } : {}),
    drysEarly: dryAt !== undefined && dryAt < deadline && dryAt < w.resetsAt,
  };
}

function stateOf(p: WindowPace): PaceState {
  if (p.usedPct >= 100) return "empty";
  if (p.deltaPct > ON_PACE_BAND || (p.drysEarly && p.deltaPct > 0)) return "over";
  if (p.deltaPct < -ON_PACE_BAND && !p.drysEarly) return "under";
  return "on";
}

export function accountPace(a: AccountView, now: number): AccountPace | undefined {
  const share = PACE_SHARE[a.tool];
  if (share === undefined) return undefined;
  const windows = a.windows.flatMap((w) =>
    w.usedPct === undefined ? [] : [{ name: w.name, usedPct: w.usedPct, ...(w.resetsAt === undefined ? {} : { resetsAt: w.resetsAt }) }]);
  const from = a.use?.next === undefined ? a.use?.nextFrom : undefined;
  const next = a.use?.next ?? from;
  const base = {
    id: a.id, tool: a.tool, label: a.label, hosts: a.hosts, windows,
    ...(a.capPct === undefined ? {} : { capPct: a.capPct }),
    ...(a.use === undefined ? {} : { use: a.use.now ? "now" as const : "idle" as const }),
    ...(next === undefined ? {} : { next: next.label ?? "another account" }),
    ...(a.use?.next?.lastRead === undefined ? {} : { nextLastRead: a.use.next.lastRead }),
    ...(from === undefined ? {} : { nextAt: from.at, ...(from.frees === true ? { nextFrees: true } : {}) }),
  };
  // No live reading: what was last read is said (words.ts), and no pace is made of it.
  if (a.away !== undefined) return { ...base, windows: [], state: "unknown", roomPct: 0, blocked: false, why: awayLine(a, now) };
  // One model's share used up (Fable's) does not stop the account.
  const blocked = a.windows.some((w) => w.scope === undefined && leftOf(w) === 0);
  if (a.error !== undefined) return { ...base, state: "unknown", roomPct: 0, blocked, why: a.error };
  let worst: WindowPace | undefined;
  for (const w of a.windows.filter(isWeekly)) {
    const p = windowPace(w, share, now, a.burn, a.binding?.name, a.use);
    if (p !== undefined && (worst === undefined || p.deltaPct > worst.deltaPct)) worst = p;
  }
  if (worst === undefined) return { ...base, state: "unknown", roomPct: 0, blocked, why: "no weekly window with a reset" };
  return { ...base, state: stateOf(worst), pace: worst, roomPct: Math.max(0, -worst.deltaPct), blocked };
}

/** Soonest reset first (use it or lose it), then the most room. */
function byReset(a: AccountPace, b: AccountPace): number {
  return (a.pace?.resetsAt ?? Infinity) - (b.pace?.resetsAt ?? Infinity) || b.roomPct - a.roomPct || a.id.localeCompare(b.id);
}

export function hasRoom(p: AccountPace): boolean {
  return p.pace !== undefined && !p.blocked && p.state !== "empty" && p.state !== "unknown" && p.roomPct > 0;
}

/** The Claude accounts as one budget, from the model's forecast. */
export function claudeTogether(m: UsageModel, now: number): ClaudeTogether | undefined {
  const f = m.claude;
  if (f === undefined) return undefined;
  const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
  const share = PACE_SHARE.claude ?? 1;
  const known = f.accounts.filter((a) => a.lastRead?.resetSince !== true);
  const counted = known.length > 0 ? known : f.accounts;
  const usedPct = mean(counted.map((a) => a.usedPct));
  const linePct = mean(counted.map((a) => Math.max(0, Math.min(100, (100 * (now - (a.resetsAt - WEEK_MS))) / (share * WEEK_MS)))));
  const delta = usedPct - linePct;
  const state: PaceState = usedPct >= 100 ? "empty" : delta > ON_PACE_BAND ? "over" : delta < -ON_PACE_BAND ? "under" : "on";
  return {
    count: f.accounts.length,
    signedIn: f.accounts.filter((a) => a.signedIn).length,
    old: known.filter((a) => a.lastRead !== undefined).length,
    resetSince: f.accounts.length - known.length,
    usedPct,
    linePct,
    state,
    ...(f.allOut === undefined ? {} : { out: f.allOut }),
  };
}

/** An account is passed over when it is nearly empty and another open one has this many points more left. */
export const CLEARLY_MORE_PCT = 20;

/** The accounts of `claude` a session could start on, in the same order, without the nearly empty ones that another has
 * clearly more room than. */
export function worthUsing(claude: readonly AccountPace[]): AccountPace[] {
  const open = claude.filter((p) => p.pace !== undefined && !p.blocked && p.state !== "empty");
  const least = Math.min(...open.map((p) => p.pace?.usedPct ?? 100));
  return open.filter((p) => {
    const used = p.pace?.usedPct ?? 100;
    return used < NEARLY_EMPTY_PCT || used - least < CLEARLY_MORE_PCT;
  });
}

/** The pace of every paced account, and the Claude account to use. `among` narrows the choice (the accounts a launcher on
 * one host can start), never the report. */
export function paceReport(m: UsageModel, now: number, among?: ReadonlySet<string>): PaceReport {
  const accounts = m.accounts.flatMap((a) => accountPace(a, now) ?? []);
  const ranks = new Map(m.accounts.map((a) => [a.id, a.rank]));
  const rank = (p: AccountPace): number => ranks.get(p.id) ?? Number.MAX_SAFE_INTEGER;
  const claudeAll = claudeTogether(m, now);
  const claude = accounts.filter((p) => p.tool === "claude" && (among === undefined || among.has(p.id)))
    .sort((a, b) => rank(a) - rank(b) || byReset(a, b));
  const worth = worthUsing(claude);
  // With only nearly empty ones left to choose among, what is left soonest lost goes first, whatever the order.
  if (worth.every((p) => (p.pace?.usedPct ?? 100) >= NEARLY_EMPTY_PCT)) worth.sort(byReset);
  const under = worth.find(hasRoom);
  // The only room under pace can be on a nearly empty account that was passed over: then the roomier one, over its
  // line or not, is the one to use, and the accounts together are not over pace.
  const roomier = under === undefined && claude.some(hasRoom) ? worth[0] : undefined;
  const pick = under ?? roomier;
  const fallback = pick === undefined ? worth[0] : undefined;
  return {
    at: now,
    accounts,
    ...(pick === undefined ? {} : { pick: pick.id }),
    ...(fallback === undefined ? {} : { fallback: fallback.id }),
    overPace: pick === undefined,
    ...(roomier === undefined ? {} : { roomier: true }),
    ...(pick !== undefined && ranks.get(pick.id) !== undefined ? { byOrder: true } : {}),
    ...(claudeAll === undefined ? {} : { claude: claudeAll }),
  };
}

/** One account's pace in a line, in the words every surface uses (words.ts):
 * "over pace · 86% used, 44% expected by now · empty ~Mon 20:14 (in ~4h), 5d before reset Sat 11:00 · 3.3%/h". */
export function paceLine(p: AccountPace, now: number): string {
  if (p.pace === undefined) return `${STATE_WORD.unknown}${p.why === undefined ? "" : ` (${localInstants(p.why, now)})`}`;
  const f = paceFacts(p);
  const parts = [f.state, usedLine(f), whenLine(f, now), rateWords(f), p.blocked && p.state !== "empty" ? "a shorter limit is full now" : undefined];
  return parts.filter((x) => x !== undefined && x !== "").join(" · ");
}

/** Whether any Claude account has a reading of now: without one, "no room" would claim what nobody has read. */
export function anyRead(r: PaceReport): boolean {
  return r.accounts.some((p) => p.tool === "claude" && p.pace !== undefined);
}

/** The report as text: the choice first, with the facts that make it, then one line per account. */
export function paceText(r: PaceReport, name: (id: string) => string): string {
  const pick = r.accounts.find((p) => p.id === r.pick);
  const head = pick !== undefined
    ? `use ${name(pick.id)} · ${[paceFacts(pick)].map((f) => [pickState(f), usedLine(f, true), whenLine(f, r.at)].filter((x) => x !== undefined && x !== "").join(" · "))[0] ?? ""} · ${r.roomier === true ? "far more room than the nearly empty one" : `${r.byOrder === true ? "the first in your order" : "the soonest reset"} with room under its pace`}`
    : `${anyRead(r) ? "over pace: no Claude account has room" : "not known: no Claude account has a live reading"}${r.fallback === undefined ? "" : `; if one must start, ${name(r.fallback)}`}`;
  return [head, ...r.accounts.map((p) => `${p.tool} ${name(p.id)}: ${paceLine(p, r.at)}`), ...(r.claude === undefined ? [] : [togetherLine(r.claude, r.at)]), `${BUDGET} · ${timesIn(r.at)}`].join("\n");
}
