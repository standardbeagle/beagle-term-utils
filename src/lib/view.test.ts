import assert from "node:assert/strict";
import { test } from "node:test";
import { parseViewArgs } from "./view.ts";

test("--open watches at the view's interval, with its panel, and is the status item's click", () => {
  const a = parseViewArgs(["--open"], 300);
  assert.ok(!(a instanceof Error));
  assert.equal(a.open, true);
  assert.equal(a.watchS, 300);
  assert.equal(a.panel, true);
  const b = parseViewArgs(["--open", "--watch", "60"], 300);
  assert.ok(!(b instanceof Error));
  assert.equal(b.watchS, 60);
});

test("--open with --status, --pin or --json is refused: it is the full view", () => {
  for (const other of ["--status", "--pin", "--json"]) {
    const r = parseViewArgs(["--open", other], 300);
    assert.ok(r instanceof Error, other);
  }
});

test("without --open nothing changes", () => {
  const a = parseViewArgs([], 300);
  assert.ok(!(a instanceof Error));
  assert.equal(a.open, false);
  assert.equal(a.watchS, undefined);
});
