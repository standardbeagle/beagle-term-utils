// The record of every reading the views take: each account's usage windows over time, kept on disk so a burn rate
// (burn.ts) survives a restart, an opened view (--open) shares the watcher's readings, and usage over weeks can be
// shown later.
//
//   ~/.local/state/fleet-views/ai-usage-samples.jsonl   (XDG_STATE_HOME respected), one Sample per line
//
// Bounded: readings older than KEEP_MS go; past FULL_MS only the first reading per account, window and hour stays
// (about 3 MB for a month of 10 accounts read every 5 minutes); never more than MAX_LINES beside each window's last reading. Each collection reads the
// file, adds its readings and writes it back atomically. Two writers at once can lose one's readings, never the file.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Sample } from "./burn.ts";
import type { UsageModel } from "./model.ts";

export const KEEP_MS = 30 * 86_400_000;
export const FULL_MS = 48 * 3_600_000;
export const MAX_LINES = 60_000;

export function samplesFile(env: NodeJS.ProcessEnv = process.env): string {
  const base = env["XDG_STATE_HOME"] ?? "";
  return join(base === "" ? join(homedir(), ".local", "state") : base, "fleet-views", "ai-usage-samples.jsonl");
}

/** The readings a model holds: each readable account's windows that have a percentage. */
export function samplesOf(m: UsageModel): Sample[] {
  return m.accounts.flatMap((a) =>
    a.error !== undefined || a.away !== undefined || a.held !== undefined
      ? []
      : a.windows.flatMap((w) =>
        w.usedPct === undefined
          ? []
          : [{ at: m.at, id: a.id, window: w.name, usedPct: w.usedPct, ...(w.resetsAt === undefined ? {} : { resetsAt: w.resetsAt }) }]));
}

function isSample(v: unknown): v is Sample {
  if (typeof v !== "object" || v === null) return false;
  const s = v as Record<string, unknown>;
  return typeof s["at"] === "number" && typeof s["id"] === "string" && typeof s["window"] === "string"
    && typeof s["usedPct"] === "number" && (s["resetsAt"] === undefined || typeof s["resetsAt"] === "number");
}

export function parseSamples(text: string): Sample[] {
  const out: Sample[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const v: unknown = JSON.parse(line);
      if (isSample(v)) out.push(v);
    } catch {
      // A torn last line (a crash mid-write of an older build) costs that line only.
    }
  }
  return out;
}

/** The bound: drop what is too old (never the newest reading of an account's window: an account signed out is still
 * listed with it), thin what is past FULL_MS to one per account, window and hour, cap the count. */
export function prune(samples: readonly Sample[], now: number): Sample[] {
  const past = [...samples].filter((s) => s.at <= now + 60_000).sort((a, b) => a.at - b.at);
  const newest = new Set(new Map(past.map((s) => [`${s.id}\u0000${s.window}`, s])).values());
  const sorted = past.filter((s) => now - s.at <= KEEP_MS || newest.has(s));
  const seen = new Set<string>();
  const kept = sorted.filter((s) => {
    if (now - s.at <= FULL_MS || newest.has(s)) return true;
    const key = `${s.id}\u0000${s.window}\u0000${String(Math.floor(s.at / 3_600_000))}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  // The cap takes the oldest, but never an account's last reading: failed reads add none, so nothing would replace it.
  let over = kept.length - MAX_LINES;
  return over <= 0 ? kept : kept.filter((s) => newest.has(s) || over-- <= 0).slice(-MAX_LINES);
}

/** A record's text, "" before there is one. Any other failure throws: taken for "empty", it would be written back so. */
export function readRecord(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch (e) {
    if (e instanceof Error && "code" in e && e.code === "ENOENT") return "";
    throw e;
  }
}

export function readSamples(file: string = samplesFile()): Sample[] {
  try {
    return parseSamples(readRecord(file));
  } catch {
    return [];
  }
}

/** Add `fresh` to the file and return everything kept. Never throws: a full or read-only disk only costs the record. */
export function recordSamples(fresh: readonly Sample[], now: number, file: string = samplesFile()): Sample[] {
  let kept: Sample[];
  try {
    kept = parseSamples(readRecord(file));
  } catch {
    return prune(fresh, now);
  }
  const all = prune([...kept, ...fresh], now);
  if (fresh.length === 0) return all;
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${String(process.pid)}.tmp`;
    writeFileSync(tmp, all.map((s) => JSON.stringify(s)).join("\n") + "\n", { mode: 0o600 });
    renameSync(tmp, file);
  } catch {
    // The rate goes on from what is in memory this run.
  }
  return all;
}
