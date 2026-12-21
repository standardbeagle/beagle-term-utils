// The queue cache behind `fleet-queue --prompt`: a small file every fleet-queue run writes after a good collection,
// so a shell prompt can show a project's queue without asking BeagleTerm (which can take seconds, or hang).
//
//   ~/.cache/fleet-views/queue.json   (XDG_CACHE_HOME respected)
//   { "v": 1, "at": <ms>, "tasks": [{ "keys": ["beagle-term", "myapp-private"], "state": "running" }, ...] }
//
// A task is listed under every name fleet-queue knows its project by: the repository (`repo`, without the
// owner/ prefix) and the asking agent's project (the BeagleTerm terminal's checkout name). Held allocations
// (CI holds, leases standing by) are not queued work and are left out.
//
// This module is on the prompt's path: node built-ins only, and types (erased) from the model.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { QueueModel, TaskState } from "./model.ts";

export type QueuedState = Exclude<TaskState, "held">;

export interface CachedTask {
  readonly keys: readonly string[];
  readonly state: QueuedState;
}

export interface QueueCache {
  readonly v: 1;
  readonly at: number;
  readonly tasks: readonly CachedTask[];
}

/** Past this age the cache's numbers are not shown as current. */
export const STALE_MS = 3 * 60_000;
/** A prompt starts a background refresh when the cache is older than this, at most once per this long. */
export const REFRESH_MS = 60_000;

export function cacheDir(env: NodeJS.ProcessEnv = process.env): string {
  const base = env["XDG_CACHE_HOME"] ?? "";
  return join(base === "" ? join(homedir(), ".cache") : base, "fleet-views");
}

export function cacheFile(env: NodeJS.ProcessEnv = process.env): string {
  return join(cacheDir(env), "queue.json");
}

export function snapshotOf(m: QueueModel): QueueCache {
  const tasks: CachedTask[] = [];
  for (const o of m.owners) {
    for (const t of o.tasks) {
      if (t.state === "held") continue;
      const keys = [...new Set([t.repo, o.project].filter((k): k is string => k !== undefined && k !== ""))];
      if (keys.length > 0) tasks.push({ keys, state: t.state });
    }
  }
  return { v: 1, at: m.at, tasks };
}

/** Write the cache for a model fleet top answered (a failed collection leaves the old file to go stale). Atomic: a
 * prompt never reads half a file. Never throws: the cache is a convenience. */
export function writeCache(m: QueueModel, file: string = cacheFile()): void {
  if (m.error !== undefined) return;
  try {
    mkdirSync(join(file, ".."), { recursive: true });
    const tmp = `${file}.${String(process.pid)}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(snapshotOf(m))}\n`);
    renameSync(tmp, file);
  } catch {
    // A read-only or full disk: the prompt shows nothing, the view itself is unaffected.
  }
}

const STATES = new Set<string>(["running", "waiting", "stalled"]);

export function parseCache(text: string): QueueCache | undefined {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof v !== "object" || v === null) return undefined;
  const { v: version, at, tasks } = v as Record<string, unknown>;
  if (version !== 1 || typeof at !== "number" || !Array.isArray(tasks)) return undefined;
  const out: CachedTask[] = [];
  for (const t of tasks as unknown[]) {
    if (typeof t !== "object" || t === null) continue;
    const { keys, state } = t as Record<string, unknown>;
    if (!Array.isArray(keys) || typeof state !== "string" || !STATES.has(state)) continue;
    out.push({ keys: keys.filter((k): k is string => typeof k === "string"), state: state as QueuedState });
  }
  return { v: 1, at, tasks: out };
}

export function readCache(file: string = cacheFile()): QueueCache | undefined {
  try {
    return parseCache(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * The prompt segment for a project known by `keys`: "q:2▶ 1⏳ 1⚠" (running, waiting, stalled), or "" when it has no
 * queued or running work. A stale cache never shows its numbers: "q:?" when it had work for the project, else "".
 */
export function segment(cache: QueueCache | undefined, keys: readonly string[], now: number): string {
  if (cache === undefined || keys.length === 0) return "";
  const want = new Set(keys);
  const n = { running: 0, waiting: 0, stalled: 0 };
  for (const t of cache.tasks) if (t.keys.some((k) => want.has(k))) n[t.state] += 1;
  if (n.running + n.waiting + n.stalled === 0) return "";
  if (now - cache.at > STALE_MS || cache.at > now + 60_000) return "q:?";
  const parts: string[] = [];
  if (n.running > 0) parts.push(`${String(n.running)}▶`);
  if (n.waiting > 0) parts.push(`${String(n.waiting)}⏳`);
  if (n.stalled > 0) parts.push(`${String(n.stalled)}⚠`);
  return `q:${parts.join(" ")}`;
}
