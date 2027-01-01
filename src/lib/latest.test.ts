import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CODE_STAMP, codeStamp, latestFile, readLatest, writeLatest } from "./latest.ts";

const parse = (v: unknown): { n: number } | undefined =>
  typeof v === "object" && v !== null && typeof (v as { n?: unknown }).n === "number" ? { n: (v as { n: number }).n } : undefined;

test("the latest model lives under the cache dir, one file per view", () => {
  assert.equal(latestFile("ai-usage", { XDG_CACHE_HOME: "/c" }), "/c/fleet-views/ai-usage.latest.json");
  assert.match(latestFile("ai-usage", {}), /\.cache\/fleet-views\/ai-usage\.latest\.json$/);
});

test("a written model reads back with when it was collected", () => {
  const file = join(mkdtempSync(join(tmpdir(), "latest-")), "sub", "v.latest.json");
  writeLatest(file, { n: 3 }, 1234);
  assert.deepEqual(readLatest(file, parse), { model: { n: 3 }, at: 1234 });
});

test("no file, a torn or foreign file, or a model the view does not recognise reads as nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "latest-"));
  assert.equal(readLatest(join(dir, "none.json"), parse), undefined);
  const file = join(dir, "v.json");
  const good = { v: 1, code: CODE_STAMP, at: 5, model: { n: 1 } };
  writeFileSync(file, JSON.stringify(good));
  assert.deepEqual(readLatest(file, parse), { model: { n: 1 }, at: 5 });
  for (const text of [JSON.stringify(good).slice(0, -8), "[]", ...[{ v: 2 }, { at: undefined }, { model: { x: 1 } }]
    .map((other) => JSON.stringify({ ...good, ...other }))]) {
    writeFileSync(file, text);
    assert.equal(readLatest(file, parse), undefined, text);
  }
});

test("a model that other code wrote reads as nothing: a watcher from before an update, with or without a stamp", () => {
  const file = join(mkdtempSync(join(tmpdir(), "latest-")), "v.json");
  for (const code of [undefined, "0123456789abcdef"]) {
    writeFileSync(file, JSON.stringify({ v: 1, code, at: 5, model: { n: 1 } }));
    assert.equal(readLatest(file, parse), undefined, String(code));
  }
});

test("the stamp changes with a source's text or name, not with a test", () => {
  const src = mkdtempSync(join(tmpdir(), "stamp-"));
  mkdirSync(join(src, "lib"));
  writeFileSync(join(src, "lib", "a.ts"), "1");
  const first = codeStamp(src);
  writeFileSync(join(src, "lib", "a.test.ts"), "1");
  assert.equal(codeStamp(src), first);
  writeFileSync(join(src, "b.ts"), "");
  const second = codeStamp(src);
  assert.notEqual(second, first);
  writeFileSync(join(src, "lib", "a.ts"), "2");
  assert.notEqual(codeStamp(src), second);
});
