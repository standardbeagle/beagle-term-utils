import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type AlertBook, applyOp, planAlerts } from "../lib/alerts.ts";
import { paceAlerts, runsDryEarly, usageAlerts } from "./alerts.ts";
import { buildModel, type HostProbe, type UsageModel, withBurn } from "./model.ts";
import { dayClock, useFormats } from "../lib/formats.ts";
import { accountPace, paceReport, paceText, PACE_SHARE, WEEK_MS } from "./pace.ts";
import { answer, launchDirs } from "./pace-cmd.ts";
import { type Account, claudeConfigs, type UsageWindow } from "./probe.ts";

const H = 3_600_000;
function must<T>(x: T | undefined): T {
  if (x === undefined) throw new Error("missing");
  return x;
}
// The fleet on 2026-12-21 at 14:00Z, with the names made up.
useFormats({ locale: "en-GB", timeZone: "UTC" });
const NOW = Date.parse("2026-12-21T14:00:00Z");

const acct = (over: Partial<Account> & Pick<Account, "id">): Account => ({ tool: "claude", label: over.id, where: "wsl", windows: [], ...over });
const week = (usedPct: number, resetsAt: string): UsageWindow => ({ name: "week", usedPct, resetsAt: Date.parse(resetsAt) });
const probe = (host: string, accounts: Account[]): HostProbe => ({ host, result: { machineId: host, hostname: host, accounts } });

/** The model with a recent rate on one account's week: two readings `spanH` apart, ending now at `usedPct`. */
function withRate(m: UsageModel, id: string, pctPerHour: number, spanH = 4): UsageModel {
  const a = m.accounts.find((x) => x.id === id);
  const w = a?.binding;
  if (w?.usedPct === undefined) throw new Error("no window");
  const samples = [
    { at: NOW - spanH * H, id, window: w.name, usedPct: w.usedPct - pctPerHour * spanH, ...(w.resetsAt === undefined ? {} : { resetsAt: w.resetsAt }) },
    { at: NOW, id, window: w.name, usedPct: w.usedPct, ...(w.resetsAt === undefined ? {} : { resetsAt: w.resetsAt }) },
  ];
  return withBurn(m, samples, NOW);
}

function today(mainRate = 3.4): UsageModel {
  const m = buildModel([
    probe("hub", [
      acct({ id: "claude:main", label: "main@example.com", windows: [week(80, "2026-12-26T11:00:00Z")] }),
      acct({ id: "codex:pro", tool: "codex", label: "codex@example.com", windows: [{ name: "5h", usedPct: 0 }, week(15, "2026-12-26T22:01:00Z")] }),
      acct({ id: "agy:ultra", tool: "agy", label: "agy@example.com", windows: [{ name: "Claude models", usedPct: 0, resetsAt: NOW + 5 * H }] }),
    ]),
    probe("tablet", [acct({ id: "claude:second", label: "second@example.com", windows: [week(96, "2026-12-22T00:00:00Z")] })]),
    probe("tablet win", [acct({ id: "claude:third", label: "third@example.com", where: "win", windows: [week(100, "2026-12-25T12:00:00Z")] })]),
  ], NOW, "hub");
  return withRate(m, "claude:main", mainRate);
}

test("the budget: Claude's week lasts 5/7 of it (0.83%/h), Codex's the whole week (0.6%/h)", () => {
  assert.equal(PACE_SHARE.claude, 5 / 7);
  assert.equal(PACE_SHARE.codex, 1);
  const r = paceReport(today(), NOW);
  const main = r.accounts.find((p) => p.id === "claude:main")?.pace;
  const codex = r.accounts.find((p) => p.id === "codex:pro")?.pace;
  assert.ok(main !== undefined && codex !== undefined);
  assert.equal(Math.round(main.targetPctPerHour * 100) / 100, 0.83);
  assert.equal(main.deadline, Date.parse("2026-12-24T11:00:00Z"), "the 5/7 point: 120 h after the week began");
  assert.equal(Math.round(codex.targetPctPerHour * 100) / 100, 0.6);
  assert.equal(codex.deadline, codex.resetsAt, "Codex may use its week up to the reset");
  assert.ok(!r.accounts.some((p) => p.tool === "agy"), "agy's pools are 5 h long: not paced");
});

test("today: main over pace and dry by ~19:52Z, second on pace past its 5/7 point, third used up, Codex under", () => {
  const r = paceReport(today(), NOW);
  const by = (id: string) => must(r.accounts.find((p) => p.id === id));
  const main = by("claude:main");
  const mp = must(main.pace);
  assert.equal(main.state, "over");
  assert.equal(Math.round(mp.linePct), 43, "51 h into a 120 h budget");
  assert.equal(mp.rateFrom, "recent");
  assert.equal(dayClock(must(mp.dryAt), NOW), "Mon 19:52");
  assert.ok(mp.drysEarly, "dry three days before its 5/7 point");
  const second = by("claude:second");
  assert.equal(must(second.pace).linePct, 100, "past its 5/7 point the rest may all be used before the reset");
  assert.equal(second.state, "on");
  assert.equal(second.roomPct, 4);
  assert.equal(by("claude:third").state, "empty");
  assert.equal(by("codex:pro").state, "under");
  assert.equal(must(by("codex:pro").pace).rateFrom, "period", "no readings over time: the period's average");
  assert.equal(r.pick, "claude:second", "resets soonest and has room: use it or lose it");
  assert.equal(r.overPace, false);
  const text = paceText(r, (id) => id);
  assert.match(text, /^use claude:second · 96% used \(4% left\) · resets Tue 00:00 \(in ~10h\) · the soonest reset with room under its pace$/m);
  assert.match(text, /^claude claude:main: in use · 80% used · ~4-9h to empty, then second once it resets Tue 00:00 · resets in ~5d · 3\.4%\/h now$/m);
  assert.match(text, /^claude claude:second: not in use · 96% used · resets Tue 00:00 \(in ~10h\)$/m, "one waiting gets no time to empty");
  assert.match(text, /^3 Claude accounts together: 92% used, 68% expected by now · all empty in ~5h\+, next refill in ~10h$/m);
});

test("the choice: soonest reset WITH room, never one that is over, used up or blocked by its 5 h window", () => {
  const reset = (h: number) => new Date(NOW + h * H).toISOString();
  // Each week began 168 h before its reset; past its 5/7 point (reset within 48 h) the line is 100.
  const m = buildModel([probe("hub", [
    acct({ id: "claude:a", windows: [week(99, reset(6)), { name: "5h", usedPct: 100, resetsAt: NOW + H }] }), // blocked now
    acct({ id: "claude:b", windows: [week(100, reset(10))] }), // used up
    acct({ id: "claude:c", windows: [week(90, reset(100))] }), // 68 h in: line 57, over
    acct({ id: "claude:d", windows: [week(30, reset(120))] }), // 48 h in: line 40, room 10
    acct({ id: "claude:e", windows: [week(5, reset(160))] }), // 8 h in: line 7, room 2, resets later
  ])], NOW);
  const r = paceReport(m, NOW);
  assert.equal(r.pick, "claude:d");
  assert.equal(r.accounts.find((p) => p.id === "claude:a")?.blocked, true);
  assert.equal(paceReport(m, NOW, new Set(["claude:a", "claude:b", "claude:c"])).pick, undefined, "`among` narrows the choice");
  const over = paceReport(m, NOW, new Set(["claude:a", "claude:b", "claude:c"]));
  assert.equal(over.overPace, true);
  assert.equal(over.fallback, "claude:c", "if a session must start: the soonest reset with quota left and nothing blocked");
});

test("the user's order decides the choice before there are readings to forecast from", () => {
  const m = buildModel([probe("hub", [
    acct({ id: "claude:a", label: "a@example.com", windows: [week(5, "2026-12-24T00:00:00Z")] }),
    acct({ id: "claude:b", label: "b@example.com", windows: [week(5, "2026-12-26T00:00:00Z")] }),
  ])], NOW);
  assert.equal(paceReport(withBurn(m, [], NOW), NOW).pick, "claude:a", "no order: the soonest reset");
  assert.equal(paceReport(withBurn(m, [], NOW, { order: ["b"] }), NOW).pick, "claude:b");
});

test("a full 5 h limit reaches the forecast: the account is not the next one", () => {
  const m = buildModel([probe("hub", [
    acct({ id: "claude:a", windows: [week(80, "2026-12-26T00:00:00Z")] }),
    acct({ id: "claude:b", windows: [week(5, "2026-12-24T00:00:00Z"), { name: "5h", usedPct: 100, resetsAt: NOW + 4 * H }] }),
    acct({ id: "claude:c", windows: [week(5, "2026-12-25T00:00:00Z")] }),
  ])], NOW);
  assert.equal(withRate(m, "claude:a", 10).claude?.next, "claude:c");
  const oneModel = buildModel([probe("hub", [
    acct({ id: "claude:a", windows: [week(80, "2026-12-26T00:00:00Z")] }),
    acct({ id: "claude:b", windows: [week(5, "2026-12-24T00:00:00Z"), { name: "week · Opus", usedPct: 100, resetsAt: NOW + 72 * H }] }),
  ])], NOW);
  assert.equal(withRate(oneModel, "claude:a", 10).claude?.next, "claude:b", "one model's limit does not stop the account");
});

test("an account that cannot be read is unknown, never chosen and never 'back on pace'", () => {
  const m = buildModel([probe("hub", [acct({ id: "claude:x", error: "access token expired", windows: [] })])], NOW);
  const p = accountPace(must(m.accounts[0]), NOW);
  assert.equal(p?.state, "unknown");
  assert.equal(paceReport(m, NOW).pick, undefined);
  assert.equal(paceAlerts(m, NOW).unsure("pace:claude:x"), true);
});

test("the pace alert: raised once hours ahead, held while over its line, 'back on pace' after, withdrawn when used up", () => {
  let book: AlertBook = {};
  const refresh = (m: UsageModel) => {
    const r = paceAlerts(m, NOW);
    const ops = planAlerts(book, r.active, r.followUp, r.unsure);
    for (const op of ops) book = applyOp(book, op, NOW, "n1", true);
    return ops;
  };
  const first = refresh(today());
  assert.equal(first.length, 1);
  const op = first[0];
  assert.ok(op?.op === "raise");
  assert.deepEqual([op.alert.key, op.alert.sig, op.alert.severity], ["pace:claude:main", "over", "warning"]);
  assert.equal(op.alert.title, "Claude main: ~4-9h to empty");
  assert.equal(op.alert.summary, "80% used · ~4-9h to empty, then second once it resets Tue 00:00 · resets in ~5d · 3.4%/h now · on hub · times in UTC");
  assert.ok(op.alert.title.length <= 80, "a notice title people read at a glance");
  assert.deepEqual(refresh(today(3.6)), [], "the same episode at another rate: not posted again");
  // Idle now (no recent use) but still over its line: the notice stands as it is.
  assert.deepEqual(refresh(today(0)), [], "an eased projection over the line holds the notice");
  // A new week: back under its line.
  const reset = buildModel([probe("hub", [acct({ id: "claude:main", label: "main@example.com", windows: [week(2, new Date(NOW + 160 * H).toISOString())] })])], NOW, "hub");
  const back = refresh(reset);
  assert.equal(back.length, 1);
  assert.ok(back[0]?.op === "clear" && back[0].followUp?.title === "Claude main: back on pace");
  assert.deepEqual(book, {});
  refresh(today());
  const empty = buildModel([probe("hub", [acct({ id: "claude:main", label: "main@example.com", windows: [week(100, "2026-12-26T11:00:00Z")] })])], NOW, "hub");
  const gone = refresh(empty);
  assert.ok(gone[0]?.op === "clear" && gone[0].followUp === undefined, "used up: the low alert says so; the pace notice goes");
});

test("a projection that runs dry less than an hour early, or an account under its line, raises nothing", () => {
  // 100 h into the week (line 83), 84% used: just over the line, at the period's own rate dry only minutes early.
  const m = buildModel([probe("hub", [acct({ id: "claude:edge", windows: [week(84, new Date(NOW + 68 * H).toISOString())] })])], NOW);
  const p = paceReport(m, NOW).accounts[0];
  assert.ok(p !== undefined && p.pace?.drysEarly === true);
  assert.equal(runsDryEarly(p), false);
  const under = buildModel([probe("hub", [acct({ id: "claude:u", windows: [week(20, new Date(NOW + 100 * H).toISOString())] })])], NOW);
  assert.deepEqual(paceAlerts(under, NOW).active, []);
});

test("the low and pace alerts share one reading, each key answered by its own kind", () => {
  const r = usageAlerts(today(), NOW, 10);
  assert.deepEqual(r.active.map((a) => a.key).sort(), ["low:claude:third", "pace:claude:main"], "second is on pace: its pace speaks, no low alarm");
  assert.equal(r.unsure("pace:claude:main"), true, "over its line: the pace kind holds it");
  assert.equal(r.followUp("pace:claude:main", { sig: "over", title: "", at: 0 })?.sig, "on-pace");
  assert.equal(r.followUp("low:claude:main", { sig: "low", title: "", at: 0 })?.title, "Claude main: down to 80% used");
});

test("--launch: the config dir an account lives in on this host, the default dir first", () => {
  const m = buildModel([
    probe("box1", [acct({ id: "claude:main", windows: [week(10, "2026-12-26T11:00:00Z")] })]),
    { host: "box1", result: { machineId: "box1", hostname: "box1", accounts: [
      acct({ id: "claude:main", where: "acct:main", windows: [week(10, "2026-12-26T11:00:00Z")] }),
      acct({ id: "claude:second", where: "acct:second", windows: [week(80, "2026-12-22T00:00:00Z")] }),
    ] } },
    probe("box2", [acct({ id: "claude:third", windows: [week(1, "2026-12-27T11:00:00Z")] })]),
  ], NOW, "box1");
  const dirs = launchDirs(m, "box1", "/accts");
  assert.deepEqual([...dirs.entries()].sort(), [["claude:main", ""], ["claude:second", "/accts/second"]]);
  const a = answer(m, NOW, { here: true, accountsDir: "/accts" });
  assert.equal(a.report.pick, "claude:second", "box2's account is not startable here");
  assert.equal(a.launch, "/accts/second");
  assert.equal(a.code, 0);
  const none = answer(buildModel([], NOW, "box1"), NOW, { here: true, accountsDir: "/accts" });
  assert.equal(none.code, 3);
  assert.equal(none.launch, undefined);
});

test("the probe reads each per-account config dir as its own sign-in place", () => {
  const home = mkdtempSync(join(tmpdir(), "pace-"));
  try {
    const accts = join(home, ".claude-accounts");
    for (const d of ["second", "third", "bad name"]) mkdirSync(join(accts, d), { recursive: true });
    const c = claudeConfigs(home, "wsl", accts);
    assert.deepEqual(c.map((x) => [x.where, x.dir.slice(home.length), x.state.slice(home.length)]), [
      ["wsl", "/.claude", "/.claude.json"],
      ["acct:second", "/.claude-accounts/second", "/.claude-accounts/second/.claude.json"],
      ["acct:third", "/.claude-accounts/third", "/.claude-accounts/third/.claude.json"],
    ]);
    assert.equal(claudeConfigs(home, "win").length, 1, "a Windows profile: its default sign-in only");
    assert.equal(claudeConfigs(home, "wsl", join(home, "missing")).length, 1);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a week's period begins 168 h before its reset", () => {
  assert.equal(WEEK_MS, 168 * H);
});

test("the report carries every window an account has a reading of, for a reader that watches them all (BeagleTerm's switch card)", () => {
  const five: UsageWindow = { name: "5h", usedPct: 99, resetsAt: NOW + H };
  const m = buildModel([probe("hub", [acct({ id: "claude:x", windows: [five, week(20, "2026-12-26T11:00:00Z"), { name: "credits", remaining: "$4" }] })])], NOW);
  assert.deepEqual(must(accountPace(must(m.accounts[0]), NOW)).windows, [
    { name: "5h", usedPct: 99, resetsAt: NOW + H },
    { name: "week", usedPct: 20, resetsAt: Date.parse("2026-12-26T11:00:00Z") },
  ]);
});
