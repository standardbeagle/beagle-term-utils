// How fast an account's usage window is being used up, from readings over time, and whether it runs out before it
// resets. Pure: the readings come from samples.ts.
//
// Never a guess: a rate needs at least two readings of the same window in the same period, at least MIN_SPAN_MS apart.
// With less, there is no rate and nothing is said.

/** One reading of one usage window of one account. */
export interface Sample {
  readonly at: number;
  /** The account id (model.ts AccountView.id). */
  readonly id: string;
  readonly window: string;
  readonly usedPct: number;
  readonly resetsAt?: number;
}

export interface Burn {
  /** Percent of the window used per hour, over the readings used (0: flat; negative: a rolling window refilling). */
  readonly pctPerHour: number;
  /** How long the readings span. */
  readonly spanMs: number;
  /** "out": at this rate the window is used up before it resets (or it has no reset known); "ok": it is not. */
  readonly verdict: "out" | "ok";
  /** verdict "out": when, at this rate. */
  readonly outAt?: number;
}

export const MIN_SPAN_MS = 15 * 60_000;
/** The rate is the recent one: readings older than this before the newest are not used. */
export const RATE_LOOKBACK_MS = 6 * 3_600_000;
/** A reset that moved by more than this is a new period, even if the percentage did not drop. */
const RESET_MOVED_MS = 3_600_000;

/**
 * The readings of the window's current period, oldest first: walking back from the newest, stop at a reset (an older
 * reading used more than a newer one, beyond a point of rounding) or a reset time that jumped.
 */
export function currentPeriod(samples: readonly Sample[]): Sample[] {
  const sorted = [...samples].sort((a, b) => a.at - b.at);
  const out: Sample[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const s = sorted[i];
    if (s === undefined) continue;
    const newer = out[0];
    if (newer !== undefined) {
      if (s.usedPct > newer.usedPct + 1) break;
      if (s.resetsAt !== undefined && newer.resetsAt !== undefined && Math.abs(s.resetsAt - newer.resetsAt) > RESET_MOVED_MS) break;
    }
    out.unshift(s);
  }
  return out;
}

/** The burn of one window from its readings (any order, one account and window), or undefined when there is no rate. */
export function burnOf(samples: readonly Sample[], now: number): Burn | undefined {
  const period = currentPeriod(samples);
  const newest = period.at(-1);
  if (newest === undefined) return undefined;
  const recent = period.filter((s) => newest.at - s.at <= RATE_LOOKBACK_MS);
  const oldest = recent[0];
  if (oldest === undefined) return undefined;
  const spanMs = newest.at - oldest.at;
  if (spanMs < MIN_SPAN_MS) return undefined;
  const pctPerHour = (newest.usedPct - oldest.usedPct) / (spanMs / 3_600_000);
  const left = Math.max(0, 100 - newest.usedPct);
  if (left <= 0) return { pctPerHour, spanMs, verdict: "out", outAt: newest.at };
  // Flat or falling (a rolling window refilling): nothing to project from, so it never runs out at this rate.
  if (pctPerHour <= 0) return { pctPerHour, spanMs, verdict: "ok" };
  const outAt = newest.at + (left / pctPerHour) * 3_600_000;
  const resetsAt = newest.resetsAt;
  if (resetsAt !== undefined && resetsAt > now && outAt >= resetsAt) return { pctPerHour, spanMs, verdict: "ok" };
  return { pctPerHour, spanMs, verdict: "out", outAt };
}

/** "~45m", "~3h", "~2d": an estimate, said as one. */
export function roughly(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000));
  if (m < 60) return `~${String(m)}m`;
  const h = Math.round(m / 60);
  if (h < 48) return `~${String(h)}h`;
  return `~${String(Math.round(h / 24))}d`;
}

/** Whether the window is refilling: a rolling window whose use is falling as old use ages out of it. */
export function refilling(b: Burn): boolean {
  return b.verdict === "ok" && b.pctPerHour < 0;
}

/** The rate as said: "12%/h", or "refilling" (never a negative rate). */
export function rateText(b: Burn | undefined): string {
  if (b === undefined) return "";
  return refilling(b) ? "refilling" : `${String(Math.round(b.pctPerHour * 10) / 10)}%/h`;
}

/** "out in ~3h", "out now", "ok to reset", "refilling", or "" with no burn. */
export function etaText(b: Burn | undefined, now: number): string {
  if (b === undefined) return "";
  if (b.verdict === "ok") return refilling(b) ? "refilling" : "ok to reset";
  const at = b.outAt ?? now;
  return at <= now ? "out now" : `out in ${roughly(at - now)}`;
}
