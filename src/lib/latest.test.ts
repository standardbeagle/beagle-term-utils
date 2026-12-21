import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { latestFile, readLatest, writeLatest } from "./latest.ts";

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
  for (const text of ["{\"v\":1,\"at\":5,\"mod", "[]", "{\"v\":2,\"at\":5,\"model\":{\"n\":1}}", "{\"v\":1,\"model\":{\"n\":1}}",
    "{\"v\":1,\"at\":5,\"model\":{\"x\":1}}"]) {
    writeFileSync(file, text);
    assert.equal(readLatest(file, parse), undefined, text);
  }
});
