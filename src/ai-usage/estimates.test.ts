import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Sample } from "./burn.ts";
import { estimatesFile, EVERY_MS, MAX_ROWS, readRows, recordEstimates, type Row, rowOf, scoreOf, settle } from "./estimates.ts";
import { FORECAST_RULE, forecastClaude } from "./forecast.ts";
import { recording, START } from "./recording.test-util.ts";
import { KEEP_MS } from "./samples.ts";
import { scoreText } from "./score-cmd.ts";

const H = 3_600_000;
const MIN = 60_000;
const NOW = 1_800_000_000_000;
const A = "claude:alice";

function must<T>(v: T | undefined): T {
  assert.ok(v !== undefined);
  return v;
}

function withFile(f: (file: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "estimates-"));
  try {
    f(join(dir, "sub", "e.jsonl"));
  } finally {
    rmSync(dir, { recursive: true });
  }
}

const week = (at: number, usedPct: number, resetsAt = NOW + 100 * H, id = A): Sample => ({ at, id, window: "week", usedPct, resetsAt });
/** Ten points an hour until NOW, at 50% then. */
const steady = [-2, -1, 0].map((h) => week(NOW + h * H, 50 + 10 * h));
const row = (): Row => rowOf(must(forecastClaude(steady, [], NOW)), steady, NOW);
const settled = (r: Row, later: readonly Sample[], now: number): Row => settle(r, new Map([[A, later]]), now);

test("the record lives beside the readings", () => {
  assert.equal(estimatesFile({ XDG_STATE_HOME: "/s" }), "/s/fleet-views/ai-usage-estimates.jsonl");
});

test("a row holds both estimates, and what was read is filled in when its time comes", () => {
  const r = row();
  assert.deepEqual([r.inUse, r.accounts[A]?.before, r.accounts[A]?.real], [A, { 1: 60, 3: 80, 6: 100 }, {}]);
  const later = [...steady, week(NOW + H + 4 * MIN, 58), week(NOW + 3 * H - 2 * MIN, 75)];
  assert.deepEqual(settled(r, later, NOW + 2 * H).accounts[A]?.real, { 1: 58 });
  assert.deepEqual(settled(r, later, NOW + 4 * H).accounts[A]?.real, { 1: 58, 3: 75 });
});

test("a gap in the readings, or an early refill, is not scored as an error", () => {
  const r = row();
  assert.deepEqual(settled(r, [...steady, week(NOW + 2 * H, 65)], NOW + 7 * H).accounts[A]?.real, {});
  assert.deepEqual(settled(r, [...steady, week(NOW + H, 0)], NOW + 2 * H).accounts[A]?.real, { 1: null });
  // Refilled and used again before the time it is checked at.
  assert.deepEqual(settled(r, [...steady, week(NOW + H, 0), week(NOW + 3 * H, 65)], NOW + 3 * H).accounts[A]?.real, { 1: null, 3: null });
  // Refilled, and already past the old use at the next reading: only the refill time tells.
  assert.deepEqual(settled(r, [...steady, week(NOW + H, 52, NOW + 168 * H)], NOW + 2 * H).accounts[A]?.real, { 1: null });
  // A run that could not read the older readings settles nothing, so a later one still can.
  const blind = settled(r, [week(NOW + H, 58)], NOW + 101 * H);
  assert.deepEqual([blind.accounts[A]?.real, blind.emptied], [{}, undefined]);
});

test("a nearer reading that may still come is waited for", () => {
  const early = [...steady, week(NOW + 46 * MIN, 55)];
  assert.deepEqual(settled(row(), early, NOW + H).accounts[A]?.real, {});
  assert.deepEqual(settled(row(), [...early, week(NOW + 61 * MIN, 65)], NOW + 61 * MIN).accounts[A]?.real, { 1: 65 });
  assert.deepEqual(settled(row(), early, NOW + 75 * MIN).accounts[A]?.real, { 1: 55 });
});

test("around the refill, only a reading on the same side of it counts", () => {
  const soon = steady.map((s) => ({ ...s, resetsAt: NOW + H }));
  const r = rowOf(must(forecastClaude(soon, [], NOW)), soon, NOW);
  assert.deepEqual([r.accounts[A]?.now[1], r.accounts[A]?.before[1]], [60, 60]);
  assert.deepEqual(settled(r, [...soon, week(NOW + H, 0, NOW + 169 * H)], NOW + 2 * H).accounts[A]?.real, {});
  assert.deepEqual(settled(r, [...soon, week(NOW + 3 * H, 9, NOW + 169 * H)], NOW + 3 * H).accounts[A]?.real, { 3: 9 });
});

test("when the account in use ran empty is recorded, or that it refilled first", () => {
  const r = row();
  assert.ok(r.empty !== undefined);
  assert.equal(settled(r, [...steady, week(NOW + H, 60)], NOW + H).emptied, undefined);
  assert.equal(settled(r, [...steady, week(NOW + 5 * H, 100), week(NOW + 6 * H, 100)], NOW + 6 * H).emptied, NOW + 5 * H);
  assert.equal(settled(r, [...steady, week(NOW + 101 * H, 3, NOW + 268 * H)], NOW + 101 * H).emptied, null);
});

test("one row every 15 minutes, 30 days and MAX_ROWS at most, and a torn line costs only itself", () => {
  withFile((file) => {
    const f = must(forecastClaude(steady, [], NOW));
    recordEstimates(undefined, steady, NOW, file);
    assert.deepEqual(readRows(file), []);
    recordEstimates(f, steady, NOW, file);
    recordEstimates(f, steady, NOW + 5 * MIN, file);
    assert.equal(readRows(file).length, 1);
    recordEstimates(f, steady, NOW + EVERY_MS, file);
    assert.equal(readRows(file).length, 2);
    appendFileSync(file, "{\"at\":1,\"ru");
    assert.equal(readRows(file).length, 2);
    recordEstimates(f, steady, NOW + EVERY_MS + KEEP_MS, file);
    assert.deepEqual(readRows(file).map((x) => x.at), [NOW + EVERY_MS, NOW + EVERY_MS + KEEP_MS]);
    const one = readFileSync(file, "utf8").split("\n")[1] ?? "";
    appendFileSync(file, `${one}\n`.repeat(MAX_ROWS + 5));
    recordEstimates(f, steady, NOW + 2 * EVERY_MS + KEEP_MS, file);
    assert.equal(readRows(file).length, MAX_ROWS);
  });
});

test("a clock set back drops nothing", () => {
  withFile((file) => {
    const f = must(forecastClaude(steady, [], NOW));
    recordEstimates(f, steady, NOW, file);
    recordEstimates(f, steady, NOW - MIN, file);
    recordEstimates(undefined, steady, NOW - H, file);
    assert.deepEqual(readRows(file).map((x) => x.at), [NOW]);
  });
});

test("an old record goes even with no forecast, and one that cannot be read is not written over", () => {
  withFile((file) => {
    recordEstimates(must(forecastClaude(steady, [], NOW)), steady, NOW, file);
    recordEstimates(undefined, [], NOW + KEEP_MS + H, file);
    assert.deepEqual(readRows(file), []);
  });
  withFile((file) => {
    mkdirSync(file, { recursive: true });
    recordEstimates(must(forecastClaude(steady, [], NOW)), steady, NOW, file);
    assert.throws(() => readRows(file));
  });
});

test("kept over a day and a half of real use, the score says which estimate was closer, and the switches on their own", () => {
  withFile((file) => {
    const all = recording();
    for (let t = START + H; t <= must(all.at(-1)).at; t += 5 * MIN) {
      const seen = all.filter((s) => s.at <= t);
      recordEstimates(forecastClaude(seen, [], t), seen, t, file);
    }
    const s = scoreOf(readRows(file));
    assert.deepEqual(s.all.map((o) => o.hours), [1, 3, 6]);
    for (const o of s.all) assert.ok(o.count > 100 && o.now < o.before, JSON.stringify(o));
    assert.ok(s.switches >= 1 && s.afterSwitch.length > 0);
    assert.ok(must(s.afterSwitch[0]).count < must(s.all[0]).count);
    assert.ok(must(s.empty).count > 10);
    assert.match(scoreText(s), /^\d+ estimates over 3\d h, \d+ account switch/);
  });
});

test("rows of another rule are not scored", () => {
  assert.equal(scoreOf([{ ...row(), rule: FORECAST_RULE + 1 }]).rows, 0);
  assert.match(scoreText(scoreOf([])), /^No estimates recorded yet/);
});
