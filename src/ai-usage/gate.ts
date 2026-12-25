// How often a Claude account's usage is asked for. The provider counts these lookups per account and refuses them for a
// while (HTTP 429) when there are many. Every ai-usage on this machine (the status item, each open panel, a one-off run)
// collects on its own, and an account is signed in on many hosts, so the limit is kept here, in one file they share:
//   ~/.local/state/fleet-views/ai-usage-claude-asks.json   (XDG_STATE_HOME respected)
// An account is asked for once in ASK_EVERY_MS, and not for BACK_OFF_MS after a refusal, or for as long as the refusal
// itself asked for (Retry-After) when that is longer, a day at most. In between, its last reading
// stands while it is recent, with its age said (away.ts heldReading). Only one collection at a time asks about Claude at all.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isRecord, parseJson } from "../lib/json.ts";
import type { HostProbe } from "./model.ts";
import { isEmptyAnswer, isExpired, isLimited, NOT_ASKED } from "./probe.ts";

const MIN = 60_000;
export const ASK_EVERY_MS = 15 * MIN;
export const BACK_OFF_MS = 30 * MIN;
/** The longest wait a refusal can ask for: the wait is kept on disk, and a nonsense one must not silence an account. */
export const MAX_WAIT_MS = 24 * 60 * MIN;
/** A collection that began this recently may still be asking: this host's probe, then the others', a minute each at most
 * (collect.ts HOST_TIMEOUT_MS), and some room. */
const ROUND_MS = 3 * MIN;
/** Stands for every Claude account. */
export const ALL = "*";

export interface Asks {
  /** When a collection that asks about Claude last began; 0 once it is done. */
  readonly roundAt: number;
  /** Account id → not to be asked for before this. */
  readonly until: Readonly<Record<string, number>>;
}

export function asksFile(env: NodeJS.ProcessEnv = process.env): string {
  const base = env["XDG_STATE_HOME"] ?? "";
  return join(base === "" ? join(homedir(), ".local", "state") : base, "fleet-views", "ai-usage-claude-asks.json");
}

export function readAsks(file: string = asksFile()): Asks {
  let v: unknown;
  try {
    v = parseJson(readFileSync(file, "utf8"));
  } catch {
    v = undefined;
  }
  const until = isRecord(v) && isRecord(v["until"]) ? v["until"] : {};
  return {
    roundAt: isRecord(v) && typeof v["roundAt"] === "number" ? v["roundAt"] : 0,
    until: Object.fromEntries(Object.entries(until).filter((e): e is [string, number] => typeof e[1] === "number")),
  };
}

export function writeAsks(a: Asks, file: string = asksFile()): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${String(process.pid)}`;
    writeFileSync(tmp, JSON.stringify(a));
    renameSync(tmp, file);
  } catch {
    // Unwritable state costs the limit, never the view.
  }
}

/** The Claude accounts not to ask for now. */
export function skips(a: Asks, now: number): string[] {
  if (a.roundAt <= now && now - a.roundAt < ROUND_MS) return [ALL];
  return Object.entries(a.until).filter(([, t]) => t > now).map(([id]) => id);
}

/** The Claude accounts these probes got an answer about, a refusal included: no other host need ask. */
export function asked(probes: readonly HostProbe[]): string[] {
  return [...new Set(probes.flatMap((p) => p.result?.accounts ?? [])
    .filter((a) => a.tool === "claude" && (a.error === undefined || (a.error !== NOT_ASKED && !isExpired(a.error)))).map((a) => a.id))];
}

/** What the probes of a round say about when each account may be asked for again. */
export function afterRound(a: Asks, probes: readonly HostProbe[], now: number): Asks {
  const until = Object.fromEntries(Object.entries(a.until).filter(([, t]) => t > now));
  for (const id of asked(probes)) {
    const reads = probes.flatMap((p) => p.result?.accounts ?? []).filter((x) => x.id === id);
    const read = reads.find((x) => x.error === undefined);
    if (read === undefined) {
      // Another failure (a network error, a rejected sign-in) is no reason to wait.
      const refusals = reads.filter((x) => isLimited(x.error));
      if (refusals.length > 0) until[id] = now + Math.min(MAX_WAIT_MS, Math.max(BACK_OFF_MS, ...refusals.map((x) => x.retryAfterMs ?? 0)));
      // An answer without limits was an answer: the lookup counted, so the next is due as after a reading.
      else if (reads.some((x) => isEmptyAnswer(x.error))) until[id] = now + ASK_EVERY_MS;
      continue;
    }
    // A reset in between is worth a look at once.
    const resets = read.windows.flatMap((w) => (w.resetsAt !== undefined && w.resetsAt > now ? [w.resetsAt] : []));
    until[id] = Math.min(now + ASK_EVERY_MS, ...resets);
  }
  return { roundAt: 0, until };
}
