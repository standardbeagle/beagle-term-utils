import assert from "node:assert/strict";
import { test } from "node:test";
import { NARROW, parseStatusWidth, WIDE, worseTone } from "../lib/status.ts";
import { buildModel } from "./model.ts";
import { fleet, NOW } from "./fixture.test-util.ts";
import { statusText, textWidth } from "./status-line.ts";

test("a number of characters fits as many accounts as that holds, the lead always", () => {
  const m = fleet();
  for (const w of [20, 60, 120]) {
    const line = statusText(m, NOW, w);
    assert.ok(line.startsWith("✻ alice "), line);
    assert.ok(textWidth(line) <= w || !line.includes("   "), `${String(w)}: ${line}`);
  }
  assert.ok(statusText(m, NOW, 400).includes("◆ agy dev"), "everything fits in 400");
});

test("nothing readable: says so in words", () => {
  assert.equal(statusText(buildModel([], NOW), NOW, NARROW), "no accounts read");
  assert.equal(statusText(buildModel([{ host: "a", error: "x" }], NOW), NOW, WIDE), "1 host not read");
});

test("--status-width: presets and a number, nothing else; tones combine worst first", () => {
  assert.equal(parseStatusWidth("narrow"), NARROW);
  assert.equal(parseStatusWidth("normal"), 80);
  assert.equal(parseStatusWidth("wide"), WIDE);
  assert.equal(parseStatusWidth("120"), 120);
  for (const bad of ["", "10", "x", "1.5"]) assert.ok(parseStatusWidth(bad) instanceof Error, bad);
  assert.equal(worseTone("ok", "warn"), "warn");
  assert.equal(worseTone("bad", "warn"), "bad");
});
