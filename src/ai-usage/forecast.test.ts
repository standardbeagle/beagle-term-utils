import assert from "node:assert/strict";
import { test } from "node:test";
import { burnOf, type Sample } from "./burn.ts";
import { type CurrentWeek, forecastClaude, SPREAD, usedAhead } from "./forecast.ts";
import { recording, START } from "./recording.test-util.ts";

const H = 3_600_000;
const NOW = Date.parse("2026-03-10T12:00:00Z");

/** Readings every 5 minutes over the last `hours`, `used` percent at `ago` hours before NOW. */
function readings(id: string, hours: number, resetsInH: number, used: (ago: number) => number): Sample[] {
  const out: Sample[] = [];
  for (let m = hours * 60; m >= 0; m -= 5) {
    out.push({ at: NOW - m * 60_000, id: `claude:${id}`, window: "week", usedPct: used(m / 60), resetsAt: NOW + resetsInH * H });
  }
  return out;
}
const now = (id: string, usedPct: number, resetsInH: number): CurrentWeek => ({ id: `claude:${id}`, label: `${id}@example.com`, usedPct, resetsAt: NOW + resetsInH * H });
function must<T>(x: T | undefined): T {
  if (x === undefined) throw new Error("missing");
  return x;
}
/** alice worked at 8%/h until 15 minutes ago, when the user switched to bob; carol waits. */
const switched = (): Sample[] => [
  ...readings("alice", 10, 100, (ago) => Math.round(96 - 8 * Math.max(0, ago - 0.25))),
  ...readings("bob", 10, 120, (ago) => (ago < 0.25 ? 2 : 1)),
  ...readings("carol", 10, 60, () => 30),
];
const switchedNow = [now("alice", 96, 100), now("bob", 2, 120), now("carol", 30, 60)];

test("a switch shows with the first point used on the new account, which gets the rate the work already had", () => {
  const f = must(forecastClaude(switched(), switchedNow, NOW));
  assert.equal(f.inUse, "claude:bob");
  assert.ok(f.nearPctPerHour > 6 && f.nearPctPerHour < 9, String(f.nearPctPerHour));
  const own = burnOf(switched().filter((s) => s.id === "claude:bob"), NOW);
  assert.ok((own?.pctPerHour ?? 0) < 0.3, "its own readings alone would say it hardly moves");
  const e = must(f.emptyAt);
  assert.ok(e.at > NOW + 10 * H && e.at < NOW + 16 * H, String((e.at - NOW) / H));
  assert.ok(e.from < e.at && e.at < e.to, "said as a range");
});

test("the next account: the soonest refill with room, or the user's order", () => {
  assert.equal(must(forecastClaude(switched(), switchedNow, NOW)).next, "claude:carol");
  const f = must(forecastClaude(switched(), switchedNow, NOW, { order: ["Alice", "nobody"] }));
  assert.equal(f.next, "claude:alice", "the start of a label is enough, in any case");
  assert.deepEqual(f.accounts.map((a) => a.id), ["claude:bob", "claude:alice", "claude:carol"]);
});

test("nobody used one in the last day: none is in use, none gets a time to empty", () => {
  const f = must(forecastClaude(readings("alice", 40, 100, () => 50), [now("alice", 50, 100)], NOW));
  assert.equal(f.inUse, undefined);
  assert.equal(f.emptyAt, undefined);
  assert.equal(f.allOut, undefined);
  assert.deepEqual(f.unusedPct, { "claude:alice": 50 });
});

test("all together: when none has room, against the first refill; steady light use lasts", () => {
  const hard = [...readings("alice", 24, 100, (ago) => 90 - 3 * ago), ...readings("bob", 24, 60, () => 80)];
  const out = must(must(forecastClaude(hard, [now("alice", 90, 100), now("bob", 80, 60)], NOW)).allOut);
  assert.ok(Math.abs((must(out.at) - NOW) / H - 10) < 0.2, "30% left at 3%/h");
  assert.ok(Math.abs((out.from - NOW) / H - 10 / SPREAD) < 0.2);
  assert.equal(out.refillAt, NOW + 60 * H);
  const light = readings("alice", 24, 20, (ago) => 20 - 0.2 * ago);
  assert.equal(must(forecastClaude(light, [now("alice", 20, 20)], NOW)).allOut, undefined);
});

test("a refill in the readings: the new week's use counts, the drop does not", () => {
  const s = [...readings("alice", 10, 100, (ago) => (ago > 5 ? 96 : Math.round(10 - 2 * ago)))];
  const f = must(forecastClaude(s, [now("alice", 10, 100)], NOW));
  assert.ok(f.laterPctPerHour > 0.8 && f.laterPctPerHour < 1.2, String(f.laterPctPerHour));
});

test("an account signed in nowhere still counts, by the name an earlier view knew; a stale one is empty again after its refill", () => {
  const f = must(forecastClaude(switched(), switchedNow.slice(0, 2), NOW, { known: new Map([["claude:carol", "carol@example.com"]]) }));
  const carol = must(f.accounts.find((a) => a.id === "claude:carol"));
  assert.deepEqual([carol.label, carol.usedPct, carol.signedIn], ["carol@example.com", 30, false]);
  const old = readings("dave", 10, 0, () => 70);
  const dave = must(must(forecastClaude(old, [], NOW)).accounts[0]);
  assert.deepEqual([dave.usedPct, dave.resetsAt], [0, NOW + 168 * H]);
});

test("too few readings, or no Claude account: no forecast", () => {
  assert.equal(forecastClaude(switched().filter((s) => s.at > NOW - 10 * 60_000), switchedNow, NOW), undefined);
  assert.equal(forecastClaude([], switchedNow, NOW), undefined);
  assert.equal(forecastClaude([{ at: NOW - H, id: "codex:x", window: "week", usedPct: 5 }], [], NOW), undefined);
});

// The replay: at every reading of the recording, forecast every account's use ahead and compare it with what was read
// then. "Before" is each account on its own, a straight line through its last six hours.
test("replayed over real use, it is closer than one line per account, 1, 3 and 6 hours ahead", () => {
  const all = recording();
  const end = must(all.at(-1)).at;
  const ids = [...new Set(all.map((s) => s.id))];
  const of = new Map(ids.map((id) => [id, all.filter((s) => s.id === id)]));
  const at = (id: string, t: number): Sample | undefined => must(of.get(id)).findLast((s) => s.at <= t);
  const lineAhead = (id: string, s: Sample, t: number, ms: number): number => {
    const reset = must(s.resetsAt);
    const began = reset - 168 * H;
    const rate = Math.max(0, burnOf(must(of.get(id)).filter((x) => x.at <= t), t)?.pctPerHour ?? s.usedPct / ((t - began) / H));
    return Math.min(100, reset <= t + ms ? rate * ((t + ms - reset) / H) : s.usedPct + (rate * ms) / H);
  };
  for (const [h, atMost] of [[1, 0.9], [3, 0.85], [6, 0.85]] as const) {
    let before = 0;
    let after = 0;
    let n = 0;
    for (let t = START + H; t + h * H <= end; t += H / 4) {
      const f = must(forecastClaude(all, [], t));
      const ahead = usedAhead(f, t, h * H);
      for (const id of ids) {
        const s = at(id, t);
        const then = at(id, t + h * H);
        // A refill nobody announced cannot be forecast, by either.
        if (s === undefined || then === undefined || (then.usedPct < s.usedPct && must(s.resetsAt) > then.at)) continue;
        before += Math.abs(lineAhead(id, s, t, h * H) - then.usedPct);
        after += Math.abs(must(ahead.get(id)) - then.usedPct);
        n++;
      }
    }
    assert.ok(n > 200, String(n));
    assert.ok(after < before * atMost, `+${String(h)}h: ${(after / n).toFixed(2)} points off, before ${(before / n).toFixed(2)}`);
  }
});

test("replayed, both switches are seen within three readings", () => {
  const all = recording();
  for (const [from, to] of [["claude:a", "claude:b"], ["claude:b", "claude:c"]] as const) {
    const first = all.find((s, i) => s.id === to && s.at > START + 12 * H && all.slice(0, i).findLast((x) => x.id === to)?.usedPct === s.usedPct - 1);
    const t = must(first).at;
    const seen = [0, 1, 2].map((k) => must(forecastClaude(all, [], t + k * 5 * 60_000)).inUse);
    assert.ok(seen.includes(to), `${from} to ${to}: ${seen.join(", ")}`);
  }
});
