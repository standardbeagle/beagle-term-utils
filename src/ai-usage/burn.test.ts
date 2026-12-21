import assert from "node:assert/strict";
import { test } from "node:test";
import { burnOf, currentPeriod, etaText, rateText, roughly, type Sample } from "./burn.ts";

const MIN = 60_000;
const H = 60 * MIN;
const NOW = 1_800_000_000_000;
const s = (agoMin: number, usedPct: number, resetsAt?: number): Sample =>
  ({ at: NOW - agoMin * MIN, id: "a", window: "week", usedPct, ...(resetsAt === undefined ? {} : { resetsAt }) });

test("no readings, one reading, or readings under 15 minutes apart: no rate, nothing said", () => {
  assert.equal(burnOf([], NOW), undefined);
  assert.equal(burnOf([s(0, 50)], NOW), undefined);
  assert.equal(burnOf([s(14, 40), s(0, 50)], NOW), undefined);
  assert.equal(etaText(undefined, NOW), "");
});

test("a rate that runs out before the reset: when, at that rate", () => {
  // 10 points in 30 min = 20%/h; 40 left → 2h; the reset is in 5h.
  const b = burnOf([s(30, 50, NOW + 5 * H), s(0, 60, NOW + 5 * H)], NOW);
  assert.ok(b !== undefined);
  assert.equal(b.verdict, "out");
  assert.equal(Math.round(b.pctPerHour), 20);
  assert.equal(b.outAt, NOW + 2 * H);
  assert.equal(etaText(b, NOW), "out in ~2h");
});

test("the reset comes first: ok to reset", () => {
  const b = burnOf([s(60, 50, NOW + H), s(0, 60, NOW + H)], NOW); // 10%/h, 40 left → 4h, reset in 1h
  assert.equal(b?.verdict, "ok");
  assert.equal(b.outAt, undefined);
  assert.equal(etaText(b, NOW), "ok to reset");
});

test("no reset known: a rising rate says when it runs out", () => {
  assert.equal(burnOf([s(60, 10), s(0, 20)], NOW)?.verdict, "out");
});

test("flat or falling usage is ok; a used-up window is out now", () => {
  assert.equal(burnOf([s(60, 30), s(0, 30)], NOW)?.verdict, "ok");
  const empty = burnOf([s(60, 90), s(0, 100)], NOW);
  assert.equal(empty?.verdict, "out");
  assert.equal(etaText(empty, NOW), "out now");
});

test("a reset between readings starts a new period: the readings before it are not used", () => {
  // 90 → reset → 5, 6: the period is the last two; they are 20 min apart, so there is a rate from them alone.
  const period = currentPeriod([s(120, 80), s(60, 90), s(20, 5), s(0, 6)]);
  assert.deepEqual(period.map((x) => x.usedPct), [5, 6]);
  assert.equal(Math.round(burnOf([s(120, 80), s(60, 90), s(20, 5), s(0, 6)], NOW)?.pctPerHour ?? 0), 3);
  // A reset time that jumped is a new period even without a drop.
  assert.deepEqual(currentPeriod([s(60, 10, NOW), s(0, 12, NOW + 7 * 24 * H)]).map((x) => x.usedPct), [12]);
});

test("the rate is the recent one: readings over 6 hours before the newest are left out", () => {
  const b = burnOf([s(10 * 60, 0), s(60, 50), s(0, 60)], NOW);
  assert.equal(Math.round(b?.pctPerHour ?? 0), 10);
});

test("estimates are said as estimates", () => {
  assert.equal(roughly(20 * MIN), "~20m");
  assert.equal(roughly(3 * H + 10 * MIN), "~3h");
  assert.equal(roughly(80 * H), "~3d");
});

test("a rolling window refilling (% left rising, used falling a little at a time) is said as refilling, never projected", () => {
  // Used 30 → 27 over an hour in half-point steps: one period (no step is a reset), a negative slope.
  const rising = [60, 50, 40, 30, 20, 10, 0].map((ago, i) => s(ago, 30 - i * 0.5, NOW + 3 * H));
  const b = burnOf(rising, NOW);
  assert.ok(b !== undefined);
  assert.ok(b.pctPerHour < 0, String(b.pctPerHour));
  assert.equal(b.verdict, "ok");
  assert.equal(b.outAt, undefined);
  assert.equal(etaText(b, NOW), "refilling");
  assert.equal(rateText(b), "refilling");
  // With no reset known, a falling series still never runs out.
  const noReset = burnOf([60, 30, 0].map((ago, i) => s(ago, 50 - i)), NOW);
  assert.equal(noReset?.verdict, "ok");
  assert.equal(noReset.outAt, undefined);
  // A rising rate is a rate.
  assert.equal(rateText(burnOf([s(60, 10), s(0, 22)], NOW)), "12%/h");
  // Flat is not refilling.
  assert.equal(etaText(burnOf([s(60, 30), s(0, 30)], NOW), NOW), "ok to reset");
});
