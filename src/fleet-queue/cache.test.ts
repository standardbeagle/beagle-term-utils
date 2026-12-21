import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { topWith } from "../lib/fake-beaglectl.ts";
import { cacheFile, parseCache, readCache, segment, snapshotOf, STALE_MS, writeCache, type QueueCache } from "./cache.ts";
import { buildModel } from "./model.ts";

const NOW = 1_797_570_000_000;

const cache = (over: Partial<QueueCache> = {}): QueueCache => ({
  v: 1,
  at: NOW - 10_000,
  tasks: [
    { keys: ["beagle-term", "myapp-private"], state: "running" },
    { keys: ["beagle-term"], state: "running" },
    { keys: ["beagle-term"], state: "waiting" },
    { keys: ["agnt"], state: "stalled" },
  ],
  ...over,
});

test("the segment counts the project's running, waiting and stalled work under any of its names", () => {
  assert.equal(segment(cache(), ["beagle-term"], NOW), "q:2▶ 1⏳");
  assert.equal(segment(cache(), ["myapp-private", "beagle-term"], NOW), "q:2▶ 1⏳", "a task is counted once");
  assert.equal(segment(cache(), ["myapp-private"], NOW), "q:1▶");
  assert.equal(segment(cache(), ["agnt"], NOW), "q:1⚠");
});

test("no work, no repository or no cache prints nothing", () => {
  assert.equal(segment(cache(), ["widget"], NOW), "");
  assert.equal(segment(cache(), [], NOW), "");
  assert.equal(segment(undefined, ["beagle-term"], NOW), "");
});

test("a stale cache never shows its numbers as current", () => {
  assert.equal(segment(cache({ at: NOW - STALE_MS - 1 }), ["beagle-term"], NOW), "q:?");
  assert.equal(segment(cache({ at: NOW - STALE_MS - 1 }), ["widget"], NOW), "", "stale and nothing for the project: nothing");
  assert.equal(segment(cache({ at: NOW + 10 * 60_000 }), ["beagle-term"], NOW), "q:?", "a cache from the future is not trusted");
  assert.equal(segment(cache({ at: NOW - STALE_MS }), ["beagle-term"], NOW), "q:2▶ 1⏳", "exactly at the limit is still fresh");
});

test("the snapshot lists queued work under its repo and its agent's project, and leaves holds out", () => {
  const m = buildModel({
    machines: [],
    allocations: [
      { id: "a", machine: "runner3", kind: "lint", state: "running", repo: "standardbeagle/beagle-term",
        origin: { processId: "p", project: "myapp-private" }, labels: {} },
      { id: "b", machine: "runner3", kind: "test", state: "waiting", repo: "widget", labels: {} },
      { id: "c", machine: "box1", kind: "ci", state: "held", repo: "standardbeagle/widget", labels: { repo: "standardbeagle/widget" } },
    ],
  }, new Map(), NOW);
  const s = snapshotOf(m);
  assert.equal(s.at, NOW);
  assert.deepEqual([...s.tasks].sort((x, y) => x.state.localeCompare(y.state)), [
    { keys: ["beagle-term", "myapp-private"], state: "running" },
    { keys: ["widget"], state: "waiting" },
  ]);
});

test("the cache round-trips through its file; a failed collection leaves the old file; junk reads as no cache", () => {
  const dir = mkdtempSync(join(tmpdir(), "fq-cache-"));
  const file = join(dir, "sub", "queue.json");
  writeCache(buildModel(topWith("tools", NOW), new Map(), NOW), file);
  assert.equal(segment(readCache(file), ["tools"], NOW), "q:1▶ 1⏳");
  const before = readFileSync(file, "utf8");
  writeCache({ ...buildModel(undefined, new Map(), NOW + 5000), error: "fleet top: timed out" }, file);
  assert.equal(readFileSync(file, "utf8"), before);
  writeFileSync(file, "{not json");
  assert.equal(readCache(file), undefined);
  assert.equal(readCache(join(dir, "missing.json")), undefined);
  assert.equal(parseCache(JSON.stringify({ v: 2, at: NOW, tasks: [] })), undefined, "another version is not read");
  const mixed = { v: 1, at: NOW, tasks: [{ keys: ["x"], state: "held" }, { keys: ["y"], state: "running" }, 3] };
  assert.deepEqual(parseCache(JSON.stringify(mixed))?.tasks, [{ keys: ["y"], state: "running" }]);
});

test("the cache lives under XDG_CACHE_HOME, else ~/.cache", () => {
  assert.equal(cacheFile({ XDG_CACHE_HOME: "/x" }), "/x/fleet-views/queue.json");
  assert.match(cacheFile({}), /\.cache\/fleet-views\/queue\.json$/);
});
