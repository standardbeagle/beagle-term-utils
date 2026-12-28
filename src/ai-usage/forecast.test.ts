import assert from "node:assert/strict";
import { test } from "node:test";
import { burnOf, type Sample } from "./burn.ts";
import { aloneAhead } from "./estimates.ts";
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
  assert.ok(e.from < e.at && e.at < must(e.to), "said as a range");
});

test("the next account: the soonest refill with room, or the user's order", () => {
  assert.equal(must(forecastClaude(switched(), switchedNow, NOW)).next, "claude:carol");
  const roomy = [now("alice", 80, 100), now("bob", 2, 120), now("carol", 30, 60)];
  const f = must(forecastClaude(switched(), roomy, NOW, { order: ["Alice", "nobody"] }));
  assert.equal(f.next, "claude:alice", "the start of a label is enough, in any case");
  assert.deepEqual(f.accounts.map((a) => a.id), ["claude:bob", "claude:alice", "claude:carol"]);
});

test("a nearly empty account is not the next one, whatever its place in the order", () => {
  const f = must(forecastClaude(switched(), switchedNow, NOW, { order: ["Alice"] }));
  assert.equal(f.next, "claude:carol", "alice has 4 % left");
  const none = must(forecastClaude(switched(), [now("alice", 96, 100), now("bob", 2, 120), now("carol", 97, 60)], NOW));
  assert.equal(none.next, undefined);
  assert.deepEqual(none.nextFrom, { id: "claude:carol", at: NOW + 60 * H }, "the first of them to refill");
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

test("a full 5 h limit: the work goes round that account until it frees, and waits when it is the only one left", () => {
  const s = [...readings("alice", 10, 100, (ago) => 98 - 4 * ago), ...readings("bob", 10, 120, () => 20)];
  const bob = { ...now("bob", 20, 120), blockedUntil: NOW + 4 * H };
  const f = must(forecastClaude(s, [now("alice", 98, 100), bob], NOW));
  assert.equal(f.next, undefined, "alice is empty in half an hour, and nobody has room then");
  assert.equal(must(usedAhead(f, NOW, 3 * H).get("claude:bob")), 20);
  assert.ok(must(usedAhead(f, NOW, 5 * H).get("claude:bob")) > 23);
  const g = must(forecastClaude([...s, ...readings("carol", 10, 140, () => 40)], [now("alice", 98, 100), bob, now("carol", 40, 140)], NOW));
  assert.equal(g.next, "claude:carol", "bob refills sooner, but cannot be used yet");
});

test("an account signed in nowhere keeps the 5 h limit it was last read with", () => {
  const s = [...readings("alice", 10, 100, (ago) => 98 - 4 * ago), ...readings("bob", 10, 120, () => 20)];
  const full: Sample = { at: NOW - H, id: "claude:bob", window: "5h", usedPct: 100, resetsAt: NOW + 4 * H };
  assert.equal(must(forecastClaude([...s, full], [now("alice", 98, 100)], NOW)).next, undefined);
  assert.equal(must(forecastClaude([...s, full], [now("alice", 98, 100), { id: "claude:bob", label: "bob" }], NOW)).next, undefined, "signed in, but not read");
  assert.equal(must(forecastClaude(s, [now("alice", 98, 100), { id: "claude:bob", label: "bob", blockedUntil: NOW + 4 * H }], NOW)).next, undefined, "only its 5 h limit read");
  assert.equal(must(forecastClaude([...s, full, { ...full, at: NOW, usedPct: 10 }], [now("alice", 98, 100)], NOW)).next, "claude:bob");
});

test("the account in use is itself blocked: next is where the work goes when it runs empty, else where it goes now", () => {
  const s = [...readings("alice", 10, 10, (ago) => 98 - 4 * ago), ...readings("bob", 10, 20, () => 92), ...readings("carol", 10, 40, () => 10)];
  const f = must(forecastClaude(s, [{ ...now("alice", 98, 10), blockedUntil: NOW + H }, now("bob", 92, 20), now("carol", 10, 40)], NOW));
  assert.deepEqual([f.inUse, f.next], ["claude:alice", "claude:carol"], "bob is empty before alice is");
  const roomy = must(forecastClaude([...readings("alice", 10, 10, (ago) => 30 - 2 * ago), ...readings("bob", 10, 200, () => 20)],
    [{ ...now("alice", 30, 10), blockedUntil: NOW + H }, now("bob", 20, 200)], NOW));
  assert.deepEqual([roomy.inUse, roomy.emptyAt, roomy.next], ["claude:alice", undefined, "claude:bob"]);
});

test("all empty before the refill, unless the work slows: no latest time from the week after", () => {
  const out = must(must(forecastClaude(readings("alice", 10, 5, (ago) => 90 - 2.5 * ago), [now("alice", 90, 5)], NOW)).allOut);
  assert.ok(Math.abs((must(out.at) - NOW) / H - 4) < 0.1);
  assert.deepEqual([out.to, out.refillAt], [undefined, NOW + 5 * H]);
});

test("a range is about one time: the ends of another week do not count", () => {
  const out = must(must(forecastClaude(readings("alice", 10, 5, (ago) => 88 - 2 * ago), [now("alice", 88, 5)], NOW)).allOut);
  const h = (at: number | undefined): number => Math.round((must(at) - NOW) / H);
  assert.deepEqual([h(out.from), h(out.at), h(out.to), h(out.refillAt)], [38, 55, 80, 173], "not the hour before the first refill, if work speeds up");
});

test("the next account is the one the forecast itself goes to: a refill on the way changes who is first", () => {
  const s = [...readings("alice", 10, 100, (ago) => 80 - 4 * ago), ...readings("bob", 10, 1, () => 90), ...readings("carol", 10, 30, () => 50)];
  assert.equal(must(forecastClaude(s, [now("alice", 80, 100), now("bob", 90, 1), now("carol", 50, 30)], NOW)).next, "claude:carol");
});

test("the slow end of the range reaches the refill first: no latest time to empty", () => {
  const f = must(forecastClaude(readings("alice", 10, 5, (ago) => 90 - 2.5 * ago), [now("alice", 90, 5)], NOW));
  assert.ok(Math.abs((must(f.emptyAt).at - NOW) / H - 4) < 0.1);
  assert.equal(must(f.emptyAt).to, undefined);
});

test("empty after a refill: the refill that ends it is the one after, not the end of the forecast", () => {
  const out = must(must(forecastClaude(readings("alice", 20, 2, (ago) => 80 - 4 * ago), [now("alice", 80, 2)], NOW)).allOut);
  assert.ok(Math.abs((must(out.at) - NOW) / H - 27) < 0.5, String((must(out.at) - NOW) / H));
  assert.deepEqual([out.refillAt, out.laterRefill], [NOW + 170 * H, true]);
});

test("the first reading after a long gap: the new week's use is no older than the new week", () => {
  const read = (ago: number, usedPct: number, resetsInH: number): Sample => ({ at: NOW - ago * H, id: "claude:alice", window: "week", usedPct, resetsAt: NOW + resetsInH * H });
  const f = must(forecastClaude([read(48, 90, -1), read(0, 10, 167)], [now("alice", 10, 167)], NOW));
  assert.ok(f.nearPctPerHour > 5, `10% in the last hour: ${String(f.nearPctPerHour)}`);
});

test("a reading not recorded yet counts when it shows a rise: a switch", () => {
  const s = [...readings("alice", 10, 100, (ago) => 80 - 4 * ago), ...readings("bob", 10, 120, () => 20)].filter((x) => x.at < NOW);
  assert.equal(must(forecastClaude(s, [now("alice", 80, 100), now("bob", 25, 120)], NOW)).inUse, "claude:bob");
  const behind = must(forecastClaude(s, [now("alice", 60, 100), now("bob", 20, 120)], NOW));
  assert.ok(behind.nearPctPerHour < 4.5, "a reading older than the recorded one is no refill");
});

test("an account signed in nowhere is not the one in use, unless a host was not read", () => {
  const s = [...readings("alice", 10, 100, (ago) => (ago < 0.2 ? 90 : 85)), ...readings("bob", 10, 120, (ago) => (ago < 0.3 ? 21 : 20))];
  assert.equal(must(forecastClaude(s, [now("bob", 21, 120)], NOW)).inUse, "claude:bob");
  assert.equal(must(forecastClaude(s, [now("bob", 21, 120)], NOW, { partial: true })).inUse, "claude:alice");
});

test("the readings must span 15 minutes; an unchanged answer may be an old one, so it does not count", () => {
  const read = (ago: number, usedPct: number): Sample => ({ at: NOW - ago * 60_000, id: "claude:alice", window: "week", usedPct, resetsAt: NOW + 24 * H });
  assert.equal(forecastClaude([read(60, 10), read(59, 11)], [], NOW), undefined, "two readings a minute apart");
  assert.equal(forecastClaude([read(20, 10)], [now("alice", 10, 24)], NOW), undefined);
  assert.equal(forecastClaude([read(30 * 60, 10), read(24 * 60 + 1, 11)], [], NOW), undefined, "nothing read in the last day");
});

test("too few readings, or no Claude account: no forecast", () => {
  const old = { at: NOW - 100 * H, id: "claude:alice", window: "week", usedPct: 50, resetsAt: NOW + 20 * H };
  assert.equal(forecastClaude([old, { ...old, id: "claude:bob", at: NOW, usedPct: 95 }], [now("bob", 95, 20)], NOW), undefined, "another account's old reading measures nothing");
  assert.equal(forecastClaude(switched().filter((s) => s.at > NOW - 10 * 60_000), switchedNow, NOW), undefined);
  assert.equal(forecastClaude([], switchedNow, NOW), undefined);
  assert.equal(forecastClaude([{ at: NOW - H, id: "codex:x", window: "week", usedPct: 5 }], [], NOW), undefined);
});

// The replay: every 15 minutes of the recording, forecast every account's use ahead and compare it with what was read
// then. "Before" is each account on its own, a straight line through its last six hours.
test("replayed over real use, it is closer than one line per account, 1, 3 and 6 hours ahead", () => {
  const all = recording();
  const end = must(all.at(-1)).at;
  const ids = [...new Set(all.map((s) => s.id))];
  const of = new Map(ids.map((id) => [id, all.filter((s) => s.id === id)]));
  const at = (id: string, t: number): Sample | undefined => must(of.get(id)).findLast((s) => s.at <= t);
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
        before += Math.abs(aloneAhead(must(of.get(id)), s.usedPct, must(s.resetsAt), t, h * H) - then.usedPct);
        after += Math.abs(must(ahead.get(id)) - then.usedPct);
        n++;
      }
    }
    assert.ok(n > 200, String(n));
    assert.ok(after < before * atMost, `+${String(h)}h: ${(after / n).toFixed(2)} points off, before ${(before / n).toFixed(2)}`);
  }
});

test("a switch is timed by the new account's first rise, also in the reading where the old one rose last", () => {
  const w = (h: number, id: string, usedPct: number): Sample => ({ at: NOW + h * H, id, window: "week", usedPct, resetsAt: NOW + 90 * H });
  const s = [w(-4, "claude:a", 80), w(-4, "claude:b", 0), w(-3, "claude:a", 90), w(-3, "claude:b", 0), w(-2, "claude:a", 91), w(-2, "claude:b", 5)];
  assert.equal(must(forecastClaude(s, [], NOW)).switchedAt, NOW - 2 * H);
  assert.equal(must(forecastClaude([...s, w(-1, "claude:b", 9)], [], NOW)).switchedAt, NOW - 2 * H);
  assert.equal(must(forecastClaude(s.slice(0, 4), [], NOW)).switchedAt, undefined);
  // One point on another account while the first goes on is no switch.
  const still = [...s.slice(0, 4), w(-2, "claude:a", 95), w(-2, "claude:b", 1)];
  assert.deepEqual([must(forecastClaude(still, [], NOW)).inUse, must(forecastClaude(still, [], NOW)).switchedAt], ["claude:a", undefined]);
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

test("work on two accounts at once: both are in use, each at its own rate", () => {
  // alice rises on the hour, bob on the half hour; carol waits.
  const s = [
    ...readings("alice", 10, 100, (ago) => 30 - Math.ceil(ago)),
    ...readings("bob", 10, 20, (ago) => 96 - 2 * Math.ceil(ago - 0.5)),
    ...readings("carol", 10, 60, () => 30),
  ];
  const f = must(forecastClaude(s, [now("alice", 30, 100), now("bob", 96, 20), now("carol", 30, 60)], NOW));
  const own = new Map(must(f.together).map((x) => [x.id, x]));
  assert.deepEqual([...own.keys()].sort(), ["claude:alice", "claude:bob"]);
  const [alice, bob] = [must(own.get("claude:alice")), must(own.get("claude:bob"))];
  assert.ok(alice.pctPerHour > 0.7 && alice.pctPerHour < 1.4, String(alice.pctPerHour));
  assert.ok(bob.pctPerHour > 1.6 && bob.pctPerHour < 2.4, String(bob.pctPerHour));
  assert.equal(must(bob.emptyAt).at < NOW + 3 * H, true, "4 % left at 2 %/h");
});

test("a switch is not use at once: the account the work left is not in use", () => {
  assert.equal(must(forecastClaude(switched(), switchedNow, NOW)).together, undefined);
});
