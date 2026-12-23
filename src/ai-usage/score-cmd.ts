// `ai-usage score`: how far off the Claude estimates were, from the record estimates.ts keeps.

import { number } from "../lib/formats.ts";
import { parseArgs } from "node:util";
import { AFTER_SWITCH_MS, type Off, readRows, type Score, scoreOf } from "./estimates.ts";

export const SCORE_USAGE = `ai-usage score — how far off the Claude estimates were

  ai-usage score          the error 1, 3 and 6 h ahead, beside the estimate it replaced (each account on its own)
  ai-usage score --json   the same as JSON

Every 15 minutes a running ai-usage records its estimate, and later what was read. Kept 30 days, on this machine.`;

const H = 3_600_000;

function table(title: string, rows: readonly Off[]): string[] {
  if (rows.length === 0) return [`${title}: nothing to compare yet`];
  return [`${title}, points off on average`, "  ahead   now  before  count",
    ...rows.map((r) => `  ${`${String(r.hours)} h`.padEnd(5)} ${number(r.now, 1).padStart(5)} ${number(r.before, 1).padStart(7)} ${String(r.count).padStart(6)}`)];
}

export function scoreText(s: Score): string {
  if (s.from === undefined || s.to === undefined) return "No estimates recorded yet: a running ai-usage records one every 15 minutes.";
  const hours = Math.round((s.to - s.from) / H);
  return [
    `${String(s.rows)} estimates over ${String(hours)} h, ${String(s.switches)} account switch${s.switches === 1 ? "" : "es"}`,
    ...table("All", s.all),
    ...table(`First ${String(AFTER_SWITCH_MS / H)} h after a switch`, s.afterSwitch),
    s.empty === undefined ? "Time to empty: no account in use has run empty yet"
      : `Time to empty: ${number(s.empty.hoursOff, 1)} h off on average, inside the range ${String(s.empty.insidePct)}% of ${String(s.empty.count)} times`,
  ].join("\n");
}

export function scoreMain(argv: readonly string[]): number {
  let v;
  try {
    v = parseArgs({ args: [...argv], options: { json: { type: "boolean", default: false }, help: { type: "boolean", short: "h", default: false } }, strict: true }).values;
  } catch (e) {
    process.stderr.write(`ai-usage score: ${e instanceof Error ? e.message : String(e)}\n\n${SCORE_USAGE}\n`);
    return 2;
  }
  if (v.help) {
    process.stdout.write(`${SCORE_USAGE}\n`);
    return 0;
  }
  let s: Score;
  try {
    s = scoreOf(readRows());
  } catch (e) {
    process.stderr.write(`ai-usage score: cannot read the record: ${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }
  process.stdout.write(`${v.json ? JSON.stringify(s) : scoreText(s)}\n`);
  return 0;
}
