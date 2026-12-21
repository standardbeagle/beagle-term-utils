import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Sample } from "./burn.ts";
import { buildModel } from "./model.ts";
import { FULL_MS, KEEP_MS, MAX_LINES, parseSamples, prune, readSamples, recordSamples, samplesFile, samplesOf } from "./samples.ts";

const NOW = 1_800_000_000_000;
const H = 3_600_000;
const s = (at: number, id = "a", window = "week"): Sample => ({ at, id, window, usedPct: 1 });

test("the record lives under the state dir", () => {
  assert.equal(samplesFile({ XDG_STATE_HOME: "/s" }), "/s/fleet-views/ai-usage-samples.jsonl");
});

test("a model's readings: every window with a percentage of every readable account", () => {
  const m = buildModel([{ host: "h", result: { machineId: "m", hostname: "h", accounts: [
    { tool: "claude", id: "c1", label: "x", where: "wsl", windows: [{ name: "5h", usedPct: 10, resetsAt: NOW + H }, { name: "week", usedPct: 40 }] },
    { tool: "opencode", id: "o1", label: "y", where: "opencode", windows: [{ name: "balance", remaining: "$3" }] },
    { tool: "codex", id: "x1", label: "z", where: "wsl", windows: [{ name: "week", usedPct: 5 }], error: "expired" },
  ] } }], NOW);
  assert.deepEqual(samplesOf(m), [
    { at: NOW, id: "c1", window: "5h", usedPct: 10, resetsAt: NOW + H },
    { at: NOW, id: "c1", window: "week", usedPct: 40 },
  ]);
});

test("bounded: 30 days kept, one per account, window and hour past 48 hours, never over the line cap", () => {
  const old = NOW - KEEP_MS - H;
  const thin = NOW - FULL_MS - 10 * H;
  const kept = prune([s(old), s(thin), s(thin + 60_000), s(thin, "b"), s(thin, "a", "5h"), s(NOW - H), s(NOW - H + 60_000)], NOW);
  assert.deepEqual(kept.map((x) => [x.at - NOW, x.id, x.window]), [
    [thin - NOW, "a", "week"], [thin - NOW, "b", "week"], [thin - NOW, "a", "5h"], [-H, "a", "week"], [-H + 60_000, "a", "week"],
  ]);
  const many = Array.from({ length: MAX_LINES + 10 }, (_, i) => s(NOW - i * 1000, `id${String(i)}`));
  assert.equal(prune(many, NOW).length, MAX_LINES);
});

test("recorded readings read back, added to what was there; a torn line costs only itself", () => {
  const file = join(mkdtempSync(join(tmpdir(), "samples-")), "sub", "s.jsonl");
  recordSamples([s(NOW - H)], NOW - H, file);
  const all = recordSamples([s(NOW)], NOW, file);
  assert.equal(all.length, 2);
  assert.deepEqual(readSamples(file), all);
  writeFileSync(file, readFileSync(file, "utf8") + "{\"at\":1,\"id\"");
  assert.equal(readSamples(file).length, 2);
  assert.deepEqual(parseSamples("not json\n{\"at\":1}\n"), []);
});
