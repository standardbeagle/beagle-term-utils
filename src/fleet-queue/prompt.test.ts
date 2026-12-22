import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fakeBeaglectl, topWith } from "../lib/fake-beaglectl.ts";
import { readCache, REFRESH_MS, segment } from "./cache.ts";
import { takeRefreshLock, wantsRefresh } from "./prompt.ts";

const MAIN = join(import.meta.dirname, "main.ts");

/** A home with a repository "demo" (origin standardbeagle/demo) and a cache directory. */
function home(): { cacheHome: string; repo: string } {
  const root = mkdtempSync(join(tmpdir(), "fq-prompt-"));
  const repo = join(root, "demo");
  mkdirSync(join(repo, ".git"), { recursive: true });
  writeFileSync(join(repo, ".git", "config"), '[remote "origin"]\n\turl = git@github.com:standardbeagle/demo.git\n');
  const cacheHome = join(root, "cache");
  mkdirSync(join(cacheHome, "fleet-views"), { recursive: true });
  return { cacheHome, repo };
}

function prompt(dir: string, env: Record<string, string>): { out: string; err: string; code: number | null } {
  const r = spawnSync(process.execPath, [MAIN, "--prompt", dir], { env: { ...process.env, ...env }, encoding: "utf8", timeout: 20_000 });
  return { out: r.stdout, err: r.stderr, code: r.status };
}

test("the refresh lock is taken once per interval", () => {
  const lock = join(mkdtempSync(join(tmpdir(), "fq-lock-")), "sub", "queue.refresh.lock");
  const now = Date.now();
  assert.equal(takeRefreshLock(lock, now), true, "no lock yet");
  assert.equal(takeRefreshLock(lock, now), false, "taken a moment ago");
  utimesSync(lock, (now - REFRESH_MS - 1000) / 1000, (now - REFRESH_MS - 1000) / 1000);
  assert.equal(takeRefreshLock(lock, now), true, "aged out");
  assert.equal(takeRefreshLock(lock, now), false);
});

test("a refresh is wanted with no cache, or one older than the refresh interval", () => {
  const now = Date.now();
  assert.equal(wantsRefresh(undefined, now), true);
  assert.equal(wantsRefresh(now - 1000, now), false);
  assert.equal(wantsRefresh(now - REFRESH_MS, now), true);
});

test("--prompt prints the project's segment from a fresh cache, and nothing outside it", () => {
  const { cacheHome, repo } = home();
  writeFileSync(join(cacheHome, "fleet-views", "queue.json"), JSON.stringify({
    v: 1, at: Date.now(), tasks: [{ keys: ["demo"], state: "running" }, { keys: ["demo"], state: "waiting" }, { keys: ["other"], state: "running" }],
  }));
  const env = { XDG_CACHE_HOME: cacheHome, FLEET_QUEUE_PROMPT_REFRESH: "0" };
  assert.deepEqual(prompt(repo, env), { out: "q:1▶ 1⏳\n", err: "", code: 0 });
  assert.deepEqual(prompt(tmpdir(), env), { out: "", err: "", code: 0 });
});

test("--prompt with a stale cache prints a marker, not its numbers", () => {
  const { cacheHome, repo } = home();
  writeFileSync(join(cacheHome, "fleet-views", "queue.json"), JSON.stringify({
    v: 1, at: Date.now() - 10 * 60_000, tasks: [{ keys: ["demo"], state: "running" }],
  }));
  assert.equal(prompt(repo, { XDG_CACHE_HOME: cacheHome, FLEET_QUEUE_PROMPT_REFRESH: "0" }).out, "q:?\n");
});

test("--prompt with no cache prints nothing at once and starts one background refresh that writes it", async () => {
  const { cacheHome, repo } = home();
  const fake = fakeBeaglectl({ statusHelp: "new", top: topWith("demo", Date.now()) });
  const env = { XDG_CACHE_HOME: cacheHome, FLEET_VIEWS_BEAGLECTL: fake.bin };
  assert.deepEqual(prompt(repo, env), { out: "", err: "", code: 0 });
  // The background refresh may already have written the cache on a fast machine: either answer is right, and the
  // count of refreshes below is what proves the second prompt started none.
  assert.ok(["", "q:1▶ 1⏳\n"].includes(prompt(repo, env).out), "a second prompt, the refresh still running or just done");
  const file = join(cacheHome, "fleet-views", "queue.json");
  for (let i = 0; i < 100 && !existsSync(file); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(segment(readCache(file), ["demo"], Date.now()), "q:1▶ 1⏳");
  assert.equal(fake.calls().filter((c) => c === "fleet top --json").length, 1, "two prompts, one refresh");
  assert.equal(fake.calls().some((c) => c.startsWith("activity")), false, "the refresh needs no terminal names");
  assert.equal(prompt(repo, env).out, "q:1▶ 1⏳\n");
});
