// The record of the Claude estimates beside what then happened, so how good they are can be read off real use they were
// not tuned on (`ai-usage score`, score-cmd.ts).
//
//   ~/.local/state/fleet-views/ai-usage-estimates.jsonl   one Row per line, one row every 15 minutes
//
// A row is written with the forecast and, beside it, the estimate this one replaced (each account alone, a line through
// its own last 6 h). Later collections fill in what was read 1, 3 and 6 h after it. Bounded: 30 days and MAX_ROWS
// (about 1.5 MB). It holds account ids and percentages, like the readings (samples.ts), and is written the same way.

import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isRecord, parseJson } from "../lib/json.ts";
import { burnOf, type Sample } from "./burn.ts";
import { type ClaudeForecast, type Estimate, FORECAST_RULE, RESET_MOVED_MS, usedAhead } from "./forecast.ts";
import { FULL_MS, KEEP_MS, readRecord, samplesFile } from "./samples.ts";

const H = 3_600_000;
const WEEK = 168 * H;

/** How far ahead each row is checked, in hours. */
export const AHEAD = [1, 3, 6] as const;
type Hours = (typeof AHEAD)[number];
/** A row at most this often: readings come every 5 minutes, and a little early still counts. */
export const EVERY_MS = 14 * 60_000;
export const MAX_ROWS = 3_000;
/** What was read this close to the time an estimate was for is what happened. */
const NEAR_READING_MS = 15 * 60_000;
/** Readings this soon after the work moved to another account are scored on their own. */
export const AFTER_SWITCH_MS = 3 * H;

type PerHours<T> = Readonly<Partial<Record<Hours, T>>>;

export interface Guess {
  readonly used: number;
  readonly resetsAt: number;
  /** Percent used that many hours ahead: the forecast's, and the account's alone. */
  readonly now: PerHours<number>;
  readonly before: PerHours<number>;
  /** What was read then; null when nobody could have known (it was refilled early). Absent: not read (yet). */
  readonly real: PerHours<number | null>;
}

export interface Row {
  readonly at: number;
  /** The rule that made it (FORECAST_RULE): only rows of one rule are scored together. */
  readonly rule: number;
  readonly inUse?: string;
  readonly switchedAt?: number;
  readonly accounts: Readonly<Record<string, Guess>>;
  /** When the account in use was to run empty. */
  readonly empty?: Estimate;
  /** When it did; null when it refilled first. Absent: neither yet. */
  readonly emptied?: number | null;
}

export function estimatesFile(env: NodeJS.ProcessEnv = process.env): string {
  return join(dirname(samplesFile(env)), "ai-usage-estimates.jsonl");
}

/** The estimate the forecast replaced: the account on its own, a line through its last 6 h, else its week's average. */
export function aloneAhead(own: readonly Sample[], usedPct: number, resetsAt: number, now: number, ms: number): number {
  const sinceStart = Math.max(H, now - (resetsAt - WEEK));
  const rate = Math.max(0, burnOf(own.filter((s) => s.at <= now), now)?.pctPerHour ?? usedPct / (sinceStart / H));
  return Math.min(100, resetsAt < now + ms ? rate * ((now + ms - resetsAt) / H) : usedPct + (rate * ms) / H);
}

/** Each account's readings of its week, oldest first. */
function weeksOf(samples: readonly Sample[]): Map<string, Sample[]> {
  const out = new Map<string, Sample[]>();
  for (const s of samples) {
    if (s.window !== "week") continue;
    const list = out.get(s.id);
    if (list === undefined) out.set(s.id, [s]);
    else list.push(s);
  }
  for (const list of out.values()) list.sort((a, b) => a.at - b.at);
  return out;
}

function round(v: number): number {
  return Math.round(v * 100) / 100;
}

function perHours<T>(of: (h: Hours) => T | undefined): PerHours<T> {
  const out: Partial<Record<Hours, T>> = {};
  for (const h of AHEAD) {
    const v = of(h);
    if (v !== undefined) out[h] = v;
  }
  return out;
}

/** The row for a forecast made at `now`. */
export function rowOf(f: ClaudeForecast, samples: readonly Sample[], now: number): Row {
  const weeks = weeksOf(samples);
  const ahead = new Map(AHEAD.map((h) => [h, usedAhead(f, now, h * H)]));
  const accounts: Record<string, Guess> = {};
  for (const a of f.accounts) {
    accounts[a.id] = {
      used: a.usedPct, resetsAt: a.resetsAt,
      now: perHours((h) => round(ahead.get(h)?.get(a.id) ?? a.usedPct)),
      before: perHours((h) => round(aloneAhead(weeks.get(a.id) ?? [], a.usedPct, a.resetsAt, now, h * H))),
      real: {},
    };
  }
  return {
    at: now, rule: FORECAST_RULE, accounts,
    ...(f.inUse === undefined ? {} : { inUse: f.inUse }),
    ...(f.switchedAt === undefined ? {} : { switchedAt: f.switchedAt }),
    ...(f.emptyAt === undefined ? {} : { empty: f.emptyAt }),
  };
}

/** What was read nearest to `t`, within NEAR_READING_MS and on the same side of the refill; null after an early refill.
 * Undefined too while a nearer reading may still come. */
function readAt(g: Guess, own: readonly Sample[], made: number, t: number, now: number): number | null | undefined {
  const later = own.filter((s) => s.at > made);
  if (now < t + NEAR_READING_MS && !later.some((s) => s.at >= t)) return undefined;
  let best: Sample | undefined;
  for (const s of later) {
    if (Math.abs(s.at - t) > NEAR_READING_MS || (s.at >= g.resetsAt) !== (t > g.resetsAt)) continue;
    if (best === undefined || Math.abs(s.at - t) < Math.abs(best.at - t)) best = s;
  }
  if (best === undefined) return undefined;
  const refilled = earlyRefill(g, later);
  return refilled !== undefined && refilled <= best.at ? null : best.usedPct;
}

/** When the account was refilled before its time: less used than the reading before, or another refill time, with the
 * week not over. */
function earlyRefill(g: Guess, later: readonly Sample[]): number | undefined {
  let before = g.used;
  for (const s of later) {
    if (s.at >= g.resetsAt) return undefined;
    if (s.usedPct < before - 1 || (s.resetsAt !== undefined && Math.abs(s.resetsAt - g.resetsAt) > RESET_MOVED_MS)) return s.at;
    before = s.usedPct;
  }
  return undefined;
}

function emptiedAt(row: Row, own: readonly Sample[], now: number): number | null | undefined {
  const g = row.inUse === undefined ? undefined : row.accounts[row.inUse];
  if (g === undefined || !goBackTo(own, row.at)) return undefined;
  const later = own.filter((s) => s.at > row.at);
  const refilled = earlyRefill(g, later) ?? g.resetsAt;
  for (const s of later) {
    if (s.at >= refilled) return null;
    if (s.usedPct >= 100) return s.at;
  }
  return now >= g.resetsAt ? null : undefined;
}

/** Whether the readings go back to the one the estimate was made from. When they do not, as in a run that could not read
 * the file, a refill in between would go unseen. */
function goBackTo(own: readonly Sample[], made: number): boolean {
  return own.some((s) => s.at <= made);
}

/** The row with what the readings now say happened. The readings are kept in full for FULL_MS; later ones are too
 * sparse to say what was used at a given time, so what is unread by then stays unread. */
export function settle(row: Row, weeks: ReadonlyMap<string, readonly Sample[]>, now: number): Row {
  const accounts: Record<string, Guess> = {};
  for (const [id, g] of Object.entries(row.accounts)) {
    accounts[id] = {
      ...g,
      real: perHours((h) => {
        const known = g.real[h];
        const t = row.at + h * H;
        if (known !== undefined || t > now || now - t > FULL_MS) return known;
        const own = weeks.get(id) ?? [];
        return goBackTo(own, row.at) ? readAt(g, own, row.at, t, now) : undefined;
      }),
    };
  }
  const emptied = row.emptied !== undefined || row.empty === undefined ? row.emptied
    : emptiedAt(row, weeks.get(row.inUse ?? "") ?? [], now);
  return { ...row, accounts, ...(emptied === undefined ? {} : { emptied }) };
}

function isRow(v: unknown): v is Row {
  return isRecord(v) && typeof v["at"] === "number" && typeof v["rule"] === "number" && isRecord(v["accounts"])
    && Object.values(v["accounts"]).every((g) => isRecord(g) && typeof g["used"] === "number" && typeof g["resetsAt"] === "number"
      && isRecord(g["now"]) && isRecord(g["before"]) && isRecord(g["real"]));
}

/** Every row kept. Throws when there is a record that cannot be read. */
export function readRows(file: string = estimatesFile()): Row[] {
  return readRecord(file).split("\n").map((l) => (l.trim() === "" ? undefined : parseJson(l))).filter(isRow);
}

/** Add the forecast made at `now` (none: only fill in what happened) and write the record back. Never throws: a disk
 * that is full or cannot be read only costs this row. */
export function recordEstimates(f: ClaudeForecast | undefined, samples: readonly Sample[], now: number, file: string = estimatesFile()): void {
  try {
    const found = readRows(file);
    const last = found.at(-1);
    if (last === undefined ? f === undefined : Math.abs(now - last.at) < EVERY_MS) return;
    // A row from a time still to come (the clock was wrong) goes when there is a new one to add; until then it is kept.
    const rows = found.filter((r) => now - r.at <= KEEP_MS && (r.at <= now || f === undefined));
    const weeks = weeksOf(samples);
    const all = [...rows.map((r) => settle(r, weeks, now)), ...(f === undefined ? [] : [rowOf(f, samples, now)])].slice(-MAX_ROWS);
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${String(process.pid)}.tmp`;
    writeFileSync(tmp, all.map((r) => JSON.stringify(r)).join("\n") + "\n", { mode: 0o600 });
    renameSync(tmp, file);
  } catch {
    // The estimate itself is unaffected.
  }
}

/** How far off both estimates were, in points of an account, on average. */
export interface Off {
  readonly hours: number;
  readonly now: number;
  readonly before: number;
  readonly count: number;
}

export interface Score {
  readonly rule: number;
  readonly from?: number;
  readonly to?: number;
  readonly rows: number;
  /** Times the work moved to another account. */
  readonly switches: number;
  readonly all: readonly Off[];
  /** Only the rows made within AFTER_SWITCH_MS of a switch. */
  readonly afterSwitch: readonly Off[];
  /** The time to empty of the account in use, where it did run empty: hours off, and how often inside the range. */
  readonly empty?: { readonly hoursOff: number; readonly insidePct: number; readonly count: number };
}

function offBy(rows: readonly Row[]): Off[] {
  return AHEAD.flatMap((h) => {
    let [now, before, count] = [0, 0, 0];
    for (const g of rows.flatMap((r) => Object.values(r.accounts))) {
      const [real, a, b] = [g.real[h], g.now[h], g.before[h]];
      if (real === undefined || real === null || a === undefined || b === undefined) continue;
      // An account that stood still, as both said it would, tells nothing about either.
      if (Math.max(Math.abs(real - g.used), Math.abs(a - g.used), Math.abs(b - g.used)) < 1) continue;
      now += Math.abs(a - real);
      before += Math.abs(b - real);
      count++;
    }
    return count === 0 ? [] : [{ hours: h, now: now / count, before: before / count, count }];
  });
}

/** Score the rows the present rule made. */
export function scoreOf(all: readonly Row[], rule: number = FORECAST_RULE): Score {
  const rows = all.filter((r) => r.rule === rule);
  const [first, last] = [rows[0], rows.at(-1)];
  const after = rows.filter((r) => r.switchedAt !== undefined && r.at - r.switchedAt <= AFTER_SWITCH_MS);
  const ran = rows.flatMap((r) => (r.empty === undefined || r.emptied === undefined || r.emptied === null ? [] : [{ guess: r.empty, real: r.emptied }]));
  const inside = ran.filter(({ guess, real }) => real >= guess.from && real <= (guess.to ?? Infinity)).length;
  return {
    rule, rows: rows.length, ...(first === undefined || last === undefined ? {} : { from: first.at, to: last.at }),
    switches: new Set(after.map((r) => r.switchedAt)).size,
    all: offBy(rows), afterSwitch: offBy(after),
    ...(ran.length === 0 ? {} : { empty: {
      hoursOff: ran.reduce((sum, { guess, real }) => sum + Math.abs(guess.at - real), 0) / ran.length / H,
      insidePct: Math.round((inside / ran.length) * 100), count: ran.length,
    } }),
  };
}
