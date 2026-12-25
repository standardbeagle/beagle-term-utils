import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { collect, recheck } from "./collect.ts";
import { acct, week } from "./fixture.test-util.ts";
import { readAsks, writeAsks } from "./gate.ts";
import { type Account, NOT_ASKED } from "./probe.ts";

/** Stand-ins for ssh and for the node of the local probe: no sign-in of the machine the test runs on is read or asked for.
 * Each prints its answer file and keeps the probe it was given. */
async function withFakeProbes(rows: string, body: (f: { answer: (who: "here" | "ssh", machineId: string, accounts: readonly Account[]) => void; given: (who: "here" | "ssh") => string }) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "collect-"));
  const env = { PATH: `${dir}:${process.env["PATH"] ?? ""}`, HOME: dir, XDG_STATE_HOME: dir, XDG_CONFIG_HOME: dir, BEAGLE_TERM_UTILS_CONFIG: "", FLEET_VIEWS_MACHINES: join(dir, "machines.txt") };
  const before = Object.keys(env).map((k) => [k, process.env[k]] as const);
  const node = process.execPath;
  try {
    for (const who of ["here", "ssh"]) {
      const file = join(dir, who);
      writeFileSync(file, `#!/bin/sh\ncat > '${file}.given'\n[ -f '${file}.json' ] || exit 255\ncat '${file}.json'\n`);
      chmodSync(file, 0o755);
    }
    writeFileSync(join(dir, "machines.txt"), rows);
    process.execPath = join(dir, "here");
    Object.assign(process.env, env);
    await body({
      answer: (who, machineId, accounts) => { writeFileSync(join(dir, `${who}.json`), JSON.stringify({ machineId, accounts })); },
      given: (who) => readFileSync(join(dir, `${who}.given`), "utf8").split("\n")[0] ?? "",
    });
  } finally {
    process.execPath = node;
    for (const [k, v] of before) {
      if (v === undefined) Reflect.deleteProperty(process.env, k);
      else process.env[k] = v;
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a re-check that is refused makes the next one leave the account alone", async () => {
  await withFakeProbes("box me@box\n", async ({ answer, given }) => {
    answer("here", "m-hub", []);
    answer("ssh", "m-box", [acct({ id: "claude:a", error: "network error" })]);
    await collect();
    assert.deepEqual(readAsks().until, {});
    answer("ssh", "m-box", [acct({ id: "claude:a", error: "HTTP 429: rate_limit_error" })]);
    await recheck("box");
    assert.ok((readAsks().until["claude:a"] ?? 0) > Date.now(), "the refusal sets a wait");
    assert.equal(readAsks().roundAt, 0, "the re-check is over");
    await recheck("box");
    assert.equal(given("ssh"), 'globalThis.AI_USAGE_SKIP = ["claude:a"];');
  });
});

test("a re-check of this machine is probed here, also where ssh does not reach its row", async () => {
  await withFakeProbes(`${hostname()} me@hub\n`, async ({ answer }) => {
    answer("here", "m-hub", []);
    const first = await collect();
    assert.ok(first.hosts.some((h) => h.host === hostname() && h.error !== undefined), "the row fails");
    answer("here", "m-hub", [acct({ id: "claude:a", error: "network error" })]);
    const m = await recheck(hostname());
    assert.ok(!(m instanceof Error));
    assert.deepEqual(m.hosts.map((h) => [h.host, h.error]), [[hostname(), undefined]]);
    assert.deepEqual(m.accounts.map((a) => a.id), ["claude:a"]);
  });
});

test("what a re-check read stands in the next round, which leaves the account alone", async () => {
  await withFakeProbes("box me@box\n", async ({ answer }) => {
    const resets = new Date(Date.now() + 48 * 3_600_000).toISOString();
    answer("here", "m-hub", []);
    answer("ssh", "m-box", [acct({ id: "claude:a", error: "network error" })]);
    await collect();
    answer("ssh", "m-box", [acct({ id: "claude:a", windows: [week(40, resets)] })]);
    await recheck("box");
    answer("ssh", "m-box", [acct({ id: "claude:a", error: NOT_ASKED })]);
    const m = await collect();
    assert.deepEqual(m.accounts.map((a) => [a.id, a.error, a.windows[0]?.usedPct]), [["claude:a", undefined, 40]]);
  });
});

test("a wait another collection set during a re-check is kept", async () => {
  await withFakeProbes("box me@box\n", async ({ answer }) => {
    answer("here", "m-hub", []);
    answer("ssh", "m-box", []);
    await collect();
    const until = { "claude:b": Date.now() + 3_600_000 };
    const checking = recheck("box");
    writeAsks({ roundAt: 0, until });
    await checking;
    assert.deepEqual(readAsks().until, until);
  });
});

test("a row with this machine's name that is another machine is asked itself", async () => {
  await withFakeProbes(`${hostname()} me@other\n`, async ({ answer }) => {
    answer("here", "m-hub", []);
    answer("ssh", "m-other", [acct({ id: "claude:a", error: "network error" })]);
    await collect();
    const m = await recheck(hostname());
    assert.ok(!(m instanceof Error));
    assert.deepEqual(m.accounts.map((a) => a.id), ["claude:a"]);
  });
});
