// The pace alert's state model (models/pace-alert.kdl) and its unprotected variant: check passes on the model and must
// find a second notice in one episode once the hold is gone. Needs statewalk on PATH (CI installs it; skipped without).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const MODELS = fileURLToPath(new URL("../../models/", import.meta.url));
const has = spawnSync("statewalk", ["--version"], { encoding: "utf8" }).status === 0;

function check(model: string): { code: number | null; out: string } {
  const out = mkdtempSync(join(tmpdir(), "statewalk-"));
  try {
    const r = spawnSync("statewalk", ["check", join(MODELS, model), "--out", out], { encoding: "utf8", timeout: 120_000 });
    return { code: r.status, out: r.stdout + r.stderr };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

test("the pace alert's model holds its invariants", { skip: !has && "needs statewalk" }, () => {
  const r = check("pace-alert.kdl");
  assert.equal(r.code, 0, r.out);
  assert.ok(!r.out.includes("VIOLATION"), r.out);
});

test("without the hold, one episode posts a second notice", { skip: !has && "needs statewalk" }, () => {
  const r = check("unprotected/pace-alert.kdl");
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.out, /VIOLATION invariant one-notice-per-episode .*a\.posts=2/);
});
