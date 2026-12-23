// fleet-queue --status end to end, against a stand-in beaglectl: what it sets, that it clears the item when it is
// stopped, and that it falls back to --pin where beaglectl has no `status set`.

import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type FakeBeaglectl, fakeBeaglectl, topWith } from "../lib/fake-beaglectl.ts";

const MAIN = join(import.meta.dirname, "main.ts");

function start(fake: FakeBeaglectl, args: readonly string[]): { child: ChildProcess; stderr: () => string; exited: Promise<number | null> } {
  const child = spawn(process.execPath, [MAIN, ...args], {
    env: {
      ...process.env,
      LC_ALL: "en_GB.UTF-8",
      FLEET_VIEWS_BEAGLECTL: fake.bin,
      BEAGLE_PROCESS_TOKEN: "test-token",
      BEAGLE_PROCESS_ID: "test",
      XDG_CACHE_HOME: mkdtempSync(join(tmpdir(), "fq-status-cache-")),
      XDG_STATE_HOME: mkdtempSync(join(tmpdir(), "fq-status-state-")),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let err = "";
  child.stderr.on("data", (b: Buffer) => (err += b.toString("utf8")));
  child.stdout.resume();
  const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => { resolve(code); }));
  return { child, stderr: () => err, exited };
}

async function until(what: string, ok: () => boolean, ms = 15_000): Promise<void> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (ok()) return;
  assert.fail(`timed out waiting for ${what}`);
}

test("--status sets one status item per refresh, and clears it when stopped", async () => {
  const fake = fakeBeaglectl({ statusHelp: "new", top: topWith("demo", Date.now()) });
  const run = start(fake, ["--status", "--no-alerts"]);
  try {
    await until("status set", () => fake.calls().some((c) => c.startsWith("status set fleet-queue ")));
    const set = fake.calls().find((c) => c.startsWith("status set fleet-queue ")) ?? "";
    // The pinned line as plain text; a few lines of detail (newlines logged as \n) ending in what a click does.
    assert.match(set, new RegExp(
      "^status set fleet-queue fleet 1 running · 1 waiting · oldest wait \\d+s · \\d\\d:\\d\\d \\S+ "
      + "--title 1 running · 1 waiting · oldest wait \\d+s \\(lint\\)\\\\nmachines: runner3 1▶ 1⏸\\\\nclick: open fleet-queue "
      + "--tone ok --click fleet-queue --open$",
    ));
    assert.equal(fake.calls().filter((c) => c === "status --help").length, 1, "asked once");
    assert.equal(fake.calls().some((c) => c.startsWith("surface pin") || c.startsWith("surface post")), false, "no panel, no pin");
    run.child.kill("SIGTERM");
    assert.equal(await run.exited, 0);
    assert.equal(fake.calls().at(-1), "status clear fleet-queue");
  } finally {
    run.child.kill("SIGKILL");
  }
});

test("--status where beaglectl has no `status set`: says so once and pins the line instead", async () => {
  const fake = fakeBeaglectl({ statusHelp: "old", top: topWith("demo", Date.now()) });
  const run = start(fake, ["--status", "--no-alerts"]);
  try {
    await until("surface pin", () => fake.calls().some((c) => c.startsWith("surface pin")));
    assert.match(run.stderr(), /no `status set`.*pinning the line above this terminal instead/);
    assert.equal(run.stderr().split("\n").filter((l) => l.includes("status set")).length, 1);
    assert.equal(fake.calls().some((c) => c.startsWith("status set")), false);
    run.child.kill("SIGINT");
    assert.equal(await run.exited, 0);
    assert.equal(fake.calls().some((c) => c.startsWith("status clear")), false);
  } finally {
    run.child.kill("SIGKILL");
  }
});

test("--status and --pin together is refused", async () => {
  const fake = fakeBeaglectl({ statusHelp: "new", top: topWith("demo", Date.now()) });
  const run = start(fake, ["--status", "--pin"]);
  assert.equal(await run.exited, 2);
  assert.match(run.stderr(), /--status and --pin show the same line; pick one/);
});
