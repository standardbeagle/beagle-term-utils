// `fleet-queue --prompt [dir]`: the queue of the project `dir` (default: the current directory) belongs to, as a few
// characters for a shell prompt, from the cache (cache.ts). It never asks BeagleTerm itself and never waits on the
// network: when the cache is older than a minute it starts one detached `fleet-queue --refresh-cache` in the
// background (a lock file keeps that to one a minute, however many prompts are drawn) and prints what the cache
// says now, or nothing.
//
// Node built-ins only: this runs on every prompt that needs it, and its budget is node's own start-up.

import { spawn } from "node:child_process";
import { mkdirSync, openSync, closeSync, renameSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { cacheDir, cacheFile, readCache, REFRESH_MS, segment } from "./cache.ts";
import { projectKeys } from "./project.ts";

/** The lock a prompt takes before starting a refresh; it is left in place and ages out after REFRESH_MS. */
export function lockFile(env: NodeJS.ProcessEnv = process.env): string {
  return join(cacheDir(env), "queue.refresh.lock");
}

function mtimeOf(file: string): number | undefined {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return undefined;
  }
}

/**
 * Take the refresh lock if no refresh was started in the last `everyMs`. Returns whether this caller took it. The lock
 * is a file created exclusively; one older than `everyMs` is moved aside first, so of two prompts drawn at the same
 * moment one wins the create.
 */
export function takeRefreshLock(lock: string, now: number, everyMs: number = REFRESH_MS): boolean {
  const at = mtimeOf(lock);
  if (at !== undefined && now - at < everyMs) return false;
  try {
    mkdirSync(join(lock, ".."), { recursive: true });
    if (at !== undefined) {
      const aside = `${lock}.${String(process.pid)}.old`;
      renameSync(lock, aside);
      unlinkSync(aside);
    }
    closeSync(openSync(lock, "wx"));
    return true;
  } catch {
    return false;
  }
}

/** Whether the cache wants a refresh: missing, or older than REFRESH_MS. */
export function wantsRefresh(cacheAt: number | undefined, now: number): boolean {
  return cacheAt === undefined || now - cacheAt >= REFRESH_MS;
}

function startRefresh(): void {
  const main = join(import.meta.dirname, "main.ts");
  try {
    const child = spawn(process.execPath, [main, "--refresh-cache"], { detached: true, stdio: "ignore" });
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // Nothing to tell a prompt about.
  }
}

export function promptMain(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): number {
  const [dir, ...rest] = argv;
  if (rest.length > 0) {
    process.stderr.write("usage: fleet-queue --prompt [dir]\n");
    return 2;
  }
  const now = Date.now();
  const cache = readCache(cacheFile(env));
  const out = segment(cache, projectKeys(dir ?? process.cwd()), now);
  if (out !== "") process.stdout.write(`${out}\n`);
  if (env["FLEET_QUEUE_PROMPT_REFRESH"] !== "0" && wantsRefresh(cache?.at, now) && takeRefreshLock(lockFile(env), now)) {
    startRefresh();
  }
  return 0;
}
