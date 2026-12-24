// `<view> --json --max-age <s>`: another program can ask often without a collection of its own each time.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { latestFile, writeLatest } from "./latest.ts";

const FIXTURE = join(import.meta.dirname, "view.fixture.ts");

/** The `n` the fixture prints with the latest model (n 1) `ageS` old; a collection of its own gives 2. */
function printed(ageS: number, ...args: string[]): number {
  const cache = mkdtempSync(join(tmpdir(), "max-age-"));
  const at = Date.now() - ageS * 1000;
  writeLatest(latestFile("demo", { XDG_CACHE_HOME: cache }), { n: 1, at }, at);
  const out = execFileSync(process.execPath, [FIXTURE, "--json", ...args], { env: { ...process.env, XDG_CACHE_HOME: cache }, encoding: "utf8" });
  return (JSON.parse(out) as { n: number }).n;
}

test("the latest reading does while it is young enough, else a new one is made", () => {
  assert.equal(printed(100, "--max-age", "300"), 1);
  assert.equal(printed(400, "--max-age", "300"), 2);
  assert.equal(printed(1), 2, "without --max-age it always collects");
});
