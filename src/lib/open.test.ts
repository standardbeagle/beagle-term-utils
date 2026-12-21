// `<view> --open`, the status item's click, end to end against a stand-in beaglectl: the panel shows the watcher's
// latest model at once (before any collection lands), is refreshed when the collection does, and stays until the user
// closes it. The click used to run the bare snapshot: nothing until a full collection (every host over ssh, up to a
// minute), then the process exited and BeagleTerm dropped its panel with it.

import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fakeBeaglectlWithEvents } from "./fake-beaglectl.ts";
import { latestFile, writeLatest } from "./latest.ts";

const FIXTURE = join(import.meta.dirname, "view.fixture.ts");

function start(env: Record<string, string>, args: readonly string[]): { child: ChildProcess; exited: Promise<number | null> } {
  const child = spawn(process.execPath, [FIXTURE, ...args], {
    env: { ...process.env, BEAGLE_PROCESS_TOKEN: "test-token", BEAGLE_PROCESS_ID: "test", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.resume();
  child.stderr.resume();
  const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => { resolve(code); }));
  return { child, exited };
}

async function until(what: string, ok: () => boolean, ms = 15_000): Promise<void> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (ok()) return;
  assert.fail(`timed out waiting for ${what}`);
}

/** The `--data` each `surface post demo` sent, in order (the fake logs argv only; the data arrives on stdin, so the
 * post's body is not logged): the count and the titles are what the log can show. */
function posts(calls: readonly string[]): string[] {
  return calls.filter((c) => c.startsWith("surface post demo "));
}

test("--open shows the watcher's latest model at once, refreshes it, and stays until the panel is closed", async () => {
  const fake = fakeBeaglectlWithEvents({ statusHelp: "new", top: {} });
  const cache = mkdtempSync(join(tmpdir(), "open-cache-"));
  const gate = join(mkdtempSync(join(tmpdir(), "open-gate-")), "go");
  writeLatest(latestFile("demo", { XDG_CACHE_HOME: cache }), { n: 1, at: Date.now() - 120_000 }, Date.now() - 120_000);
  const run = start({ FLEET_VIEWS_BEAGLECTL: fake.bin, XDG_CACHE_HOME: cache, XDG_STATE_HOME: cache, FIXTURE_GATE: gate }, ["--open"]);
  try {
    // Shown before the collection can have landed: the gate is still shut.
    await until("the cached model posted", () => posts(fake.calls()).length >= 1);
    assert.equal(posts(fake.calls()).length, 1);
    writeFileSync(gate, "");
    await until("the fresh model posted", () => posts(fake.calls()).length >= 2);
    // The collection is the view's newest data now, for the next click.
    const latest = JSON.parse(readFileSync(latestFile("demo", { XDG_CACHE_HOME: cache }), "utf8")) as { model: { n: number } };
    assert.equal(latest.model.n, 2);
    // Still running: the panel is the process's, and it stays while the process does.
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(run.child.exitCode, null, "--open must not exit by itself");
    fake.press([{ surfaceId: "demo", type: "dismissed" }]);
    assert.equal(await run.exited, 0);
  } finally {
    run.child.kill("SIGKILL");
  }
});

test("--open with nothing cached shows the view as soon as the first collection lands, and stays", async () => {
  const fake = fakeBeaglectlWithEvents({ statusHelp: "new", top: {} });
  const cache = mkdtempSync(join(tmpdir(), "open-cache-"));
  const run = start({ FLEET_VIEWS_BEAGLECTL: fake.bin, XDG_CACHE_HOME: cache, XDG_STATE_HOME: cache }, ["--open"]);
  try {
    await until("the first post", () => posts(fake.calls()).length >= 1);
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(run.child.exitCode, null);
    run.child.kill("SIGTERM");
    assert.equal(await run.exited, 0);
  } finally {
    run.child.kill("SIGKILL");
  }
});

test("a watcher writes each collection as the view's latest model", async () => {
  const fake = fakeBeaglectlWithEvents({ statusHelp: "new", top: {} });
  const cache = mkdtempSync(join(tmpdir(), "open-cache-"));
  const run = start({ FLEET_VIEWS_BEAGLECTL: fake.bin, XDG_CACHE_HOME: cache, XDG_STATE_HOME: cache }, ["--status", "--no-alerts"]);
  try {
    await until("status set", () => fake.calls().some((c) => c.startsWith("status set demo ")));
    const latest = JSON.parse(readFileSync(latestFile("demo", { XDG_CACHE_HOME: cache }), "utf8")) as { v: number; model: { n: number } };
    assert.equal(latest.v, 1);
    assert.equal(latest.model.n, 2);
    run.child.kill("SIGTERM");
    assert.equal(await run.exited, 0);
  } finally {
    run.child.kill("SIGKILL");
  }
});

test("--open raises no notices: the --status watcher does, and two would raise each twice", async () => {
  const fake = fakeBeaglectlWithEvents({ statusHelp: "new", top: {} });
  const cache = mkdtempSync(join(tmpdir(), "open-cache-"));
  const run = start({ FLEET_VIEWS_BEAGLECTL: fake.bin, XDG_CACHE_HOME: cache, XDG_STATE_HOME: cache, FIXTURE_ALERT: "1" }, ["--open"]);
  try {
    await until("the first post", () => posts(fake.calls()).length >= 1);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(fake.calls().some((c) => c.startsWith("notice")), false);
    run.child.kill("SIGTERM");
    assert.equal(await run.exited, 0);
  } finally {
    run.child.kill("SIGKILL");
  }
});
