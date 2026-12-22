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

import { type Burn } from "./burn.ts";
import { leftOf, type AccountView, type UsageModel } from "./model.ts";
import type { Tool, UsageWindow } from "./probe.ts";
import { BUDGET, paceFacts, rateWords, STATE_WORD, usedLine, whenLine } from "./words.ts";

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
  /** It runs dry before its deadline, at that rate. */
  readonly drysEarly: boolean;
}

export interface AccountPace {
  readonly id: string;
  readonly tool: Tool;
  readonly label: string;
  readonly hosts: readonly string[];
  readonly state: PaceState;
  /** The paced window furthest ahead of its line (absent: state unknown). */
  readonly pace?: WindowPace;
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
}

function isWeekly(w: UsageWindow): boolean {
  return w.name === "week" || w.name.startsWith("week ");
}

/** The pace of one weekly window, or undefined without a percentage and a reset. */
export function windowPace(w: UsageWindow, share: number, now: number, burn: Burn | undefined, burnWindow: string | undefined): WindowPace | undefined {
  if (w.usedPct === undefined || w.resetsAt === undefined) return undefined;
  const periodStart = w.resetsAt - WEEK_MS;
  const deadline = periodStart + share * WEEK_MS;
  const span = deadline - periodStart;
  const linePct = Math.max(0, Math.min(100, (100 * (now - periodStart)) / span));
  const usedPct = Math.max(0, Math.min(100, w.usedPct));
  const left = 100 - usedPct;
  const elapsedH = (now - periodStart) / H;
  const rate: { ratePctPerHour: number; rateFrom: "recent" | "period" } | undefined =
    burn !== undefined && burnWindow === w.name ? { ratePctPerHour: burn.pctPerHour, rateFrom: "recent" }
      : elapsedH >= 1 ? { ratePctPerHour: usedPct / elapsedH, rateFrom: "period" } : undefined;
  const ratePctPerHour = rate?.ratePctPerHour;
  const dryAt = left <= 0 ? now : ratePctPerHour !== undefined && ratePctPerHour > 0 ? now + (left / ratePctPerHour) * H : undefined;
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
  const base = { id: a.id, tool: a.tool, label: a.label, hosts: a.hosts, windows };
  const blocked = a.windows.some((w) => leftOf(w) === 0);
  if (a.error !== undefined) return { ...base, state: "unknown", roomPct: 0, blocked, why: a.error };
  let worst: WindowPace | undefined;
  for (const w of a.windows.filter(isWeekly)) {
    const p = windowPace(w, share, now, a.burn, a.binding?.name);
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

/** The pace of every paced account, and the Claude account to use. `among` narrows the choice (the accounts a launcher on
 * one host can start), never the report. */
export function paceReport(m: UsageModel, now: number, among?: ReadonlySet<string>): PaceReport {
  const accounts = m.accounts.flatMap((a) => accountPace(a, now) ?? []);
  const claude = accounts.filter((p) => p.tool === "claude" && (among === undefined || among.has(p.id))).sort(byReset);
  const pick = claude.find(hasRoom);
  const fallback = pick === undefined
    ? claude.find((p) => p.pace !== undefined && !p.blocked && p.state !== "empty")
    : undefined;
  return {
    at: now,
    accounts,
    ...(pick === undefined ? {} : { pick: pick.id }),
    ...(fallback === undefined ? {} : { fallback: fallback.id }),
    overPace: pick === undefined,
  };
}

/** "Mon 19:55Z": an instant as the alerts and the pace text say it, the same on every host. */
export function utcClock(at: number): string {
  const d = new Date(at);
  const day = d.toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" });
  const hm = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
  return `${day} ${hm}Z`;
}

/** One account's pace in a line, in the words every surface uses (words.ts):
 * "over pace · 86% used, 44% expected by now · empty ~Mon 20:14Z (in ~4h), 5d before reset Sat 11:00Z · 3.3%/h". */
export function paceLine(p: AccountPace, now: number): string {
  if (p.pace === undefined) return `${STATE_WORD.unknown}${p.why === undefined ? "" : ` (${p.why})`}`;
  const f = paceFacts(p);
  const parts = [f.state, usedLine(f), whenLine(f, now), rateWords(f), p.blocked && p.state !== "empty" ? "a shorter limit is full now" : undefined];
  return parts.filter((x) => x !== undefined && x !== "").join(" · ");
}

/** The report as text: the choice first, with the facts that make it, then one line per account. */
export function paceText(r: PaceReport, name: (id: string) => string): string {
  const pick = r.accounts.find((p) => p.id === r.pick);
  const head = pick !== undefined
    ? `use ${name(pick.id)} · ${[paceFacts(pick)].map((f) => [f.state, usedLine(f, true), whenLine(f, r.at)].filter((x) => x !== undefined && x !== "").join(" · "))[0] ?? ""} · the soonest reset with room under its pace`
    : `over pace: no Claude account has room${r.fallback === undefined ? "" : `; if one must start, ${name(r.fallback)}`}`;
  return [head, ...r.accounts.map((p) => `${p.tool} ${name(p.id)}: ${paceLine(p, r.at)}`), BUDGET].join("\n");
}
