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

test("--status-width: with --status only, presets or characters, normal by default", () => {
  const d = parseViewArgs(["--status"], 300);
  assert.ok(!(d instanceof Error));
  assert.equal(d.statusWidth, 80);
  const n = parseViewArgs(["--status", "--status-width", "narrow"], 300);
  assert.ok(!(n instanceof Error));
  assert.equal(n.statusWidth, 0);
  const c = parseViewArgs(["--status", "--status-width", "120"], 300);
  assert.ok(!(c instanceof Error));
  assert.equal(c.statusWidth, 120);
  assert.ok(parseViewArgs(["--status-width", "wide"], 300) instanceof Error, "without --status");
  assert.ok(parseViewArgs(["--status", "--status-width", "huge"], 300) instanceof Error);
});

test("--json --max-age takes seconds, and goes only with --json", () => {
  const a = parseViewArgs(["--json", "--max-age", "300"], 300);
  assert.ok(!(a instanceof Error));
  assert.equal(a.maxAgeS, 300);
  const plain = parseViewArgs(["--json"], 300);
  assert.ok(!(plain instanceof Error));
  assert.equal(plain.maxAgeS, undefined);
  assert.ok(parseViewArgs(["--max-age", "300"], 300) instanceof Error, "without --json");
  for (const bad of ["-1", "", "soon"]) assert.ok(parseViewArgs(["--json", `--max-age=${bad}`], 300) instanceof Error, bad);
});
