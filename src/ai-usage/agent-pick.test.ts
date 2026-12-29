// Which Claude account a new agent starts on (agent-pick.ts), and what a cap does to the forecast and to what is shown.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseConfig } from "../lib/config.ts";
import { useFormats } from "../lib/formats.ts";
import { agentPick } from "./agent-pick.ts";
import type { Sample } from "./burn.ts";
import { forecastClaude } from "./forecast.ts";
import { buildModel, type HostProbe, type UsageModel, withBurn } from "./model.ts";
import { answer } from "./pace-cmd.ts";
import { paceReport, paceText } from "./pace.ts";
import type { Account } from "./probe.ts";

const H = 3_600_000;
useFormats({ locale: "en-GB", timeZone: "UTC" });
const NOW = Date.parse("2026-12-21T14:00:00Z");
const CAPS = { "own@": 85 };
const names = new Map(["own", "alice", "bob"].map((n) => [`claude:${n}`, `${n}@example.com`]));

interface Seat { readonly used?: number; readonly resetsInH?: number; readonly acct?: string; readonly five?: number; readonly loginEndsInH?: number; readonly error?: string }
const seat = (name: string, s: Seat): Account => ({
  tool: "claude", id: `claude:${name}`, label: `${name}@example.com`, where: s.acct ?? `acct:${name}`, loginEndsAt: NOW + (s.loginEndsInH ?? 400) * H,
  windows: s.used === undefined ? [] : [{ name: "5h", usedPct: s.five ?? 0, resetsAt: NOW + H }, { name: "week", usedPct: s.used, resetsAt: NOW + (s.resetsInH ?? 100) * H }],
  ...(s.error === undefined ? {} : { error: s.error }),
});
const EXPIRED = "access token expired 2026-12-21T04:00Z; no new reading until Claude Code next refreshes it";
const hub = (accounts: Account[]): HostProbe => ({ host: "hub", result: { machineId: "hub", hostname: "hub", accounts } });
const read = (name: string, usedPct: number, resetsInH: number, agoH = 10): Sample => ({ at: NOW - agoH * H, id: `claude:${name}`, window: "week", usedPct, resetsAt: NOW + resetsInH * H });
const model = (accounts: Account[], samples: Sample[] = [], order: string[] = []): UsageModel =>
  withBurn(buildModel([hub(accounts)], NOW, "hub"), samples, NOW, { caps: CAPS, known: names, order });
const ask = (m: UsageModel): ReturnType<typeof answer> => answer(m, NOW, { here: true, agent: true, accountsDir: "/accts" });

test("the account lost soonest, whatever the user's order and its pace line, until about 10 % is left", () => {
  const three = (bob: number): UsageModel => model([seat("own", { used: 5, resetsInH: 150 }), seat("alice", { used: 20, resetsInH: 90 }), seat("bob", { used: bob, resetsInH: 30 })], [], ["own"]);
  assert.equal(ask(three(89)).launch, "/accts/bob");
  assert.equal(ask(three(90)).launch, "/accts/alice");
  assert.equal(ask(three(90)).code, 0);
});

test("a capped account counts as empty at its cap: next account at 10 points before it, never started at it", () => {
  const two = (own: number, alice: number): UsageModel => model([seat("own", { used: own, resetsInH: 20 }), seat("alice", { used: alice, resetsInH: 90 })]);
  assert.equal(ask(two(74, 20)).launch, "/accts/own");
  assert.equal(ask(two(75, 20)).launch, "/accts/alice");
  assert.equal(ask(two(84, 100)).launch, "/accts/own", "the last points are used when no other has more");
  const none = ask(two(85, 100));
  assert.equal(none.launch, undefined, "nothing falls back to the capped account");
  assert.equal(none.code, 1);
  assert.equal(none.report.fallback, undefined);
  assert.match(none.why ?? "", /own: 85% used, agents stop at 85%.*alice: 100% used/);
  assert.equal(answer(two(85, 100), NOW, { here: true, accountsDir: "/accts" }).launch, "/accts/own", "the person's own session is not capped");
});

test("a full 5 h limit keeps agents off an account", () => {
  assert.equal(ask(model([seat("bob", { used: 10, resetsInH: 30, five: 100 }), seat("alice", { used: 20 })])).launch, "/accts/alice");
});

test("an idle account whose access token ran out still counts by its last reading, while its sign-in stands", () => {
  const resting = seat("bob", { error: EXPIRED });
  const alice = seat("alice", { used: 20, resetsInH: 90 });
  assert.equal(ask(model([resting, alice], [read("bob", 40, 30)])).launch, "/accts/bob");
  assert.equal(ask(model([resting, alice], [read("bob", 97, 30)])).launch, "/accts/alice", "as last read it is nearly empty");
  assert.equal(ask(model([resting, alice], [read("bob", 97, -5)])).launch, "/accts/alice", "refilled since: its week ends after alice's");
  assert.equal(ask(model([resting], [read("bob", 97, -5)])).launch, "/accts/bob");
  assert.equal(ask(model([seat("own", { error: EXPIRED })], [read("own", 4, 30)])).launch, undefined, "a capped one may have been used by the person since: only a reading of now will do");
  assert.equal(ask(model([seat("bob", { error: "HTTP 500" })], [read("bob", 4, 30)])).launch, undefined, "a read that failed says nothing");
});

test("a sign-in that has ended is not started on, and the reason says so", () => {
  const ended = ask(model([seat("bob", { error: EXPIRED, loginEndsInH: -1 })], [read("bob", 4, 30)]));
  assert.equal(ended.launch, undefined);
  assert.match(ended.why ?? "", /bob: its sign-in here has ended/);
  const m = withBurn(buildModel([hub([seat("bob", { error: EXPIRED, loginEndsInH: -1 })]), { host: "box", result: { machineId: "box", hostname: "box", accounts: [seat("bob", { used: 10 })] } }], NOW, "hub"), [], NOW, { caps: CAPS });
  assert.equal(ask(m).launch, undefined, "it is live on another machine, which does not help here");
  assert.match(ask(model([])).why ?? "", /bob: not signed in here/);
  assert.equal(ask(withBurn(buildModel([], NOW, "hub"), [], NOW)).why, "no Claude account is signed in here");
});

test("agents start in the account's own folder, which no switch of the default sign-in touches", () => {
  const m = model([seat("alice", { used: 20, acct: "wsl" }), seat("alice", { used: 20 })]);
  assert.equal(ask(m).launch, "/accts/alice");
  assert.equal(answer(m, NOW, { here: true, accountsDir: "/accts" }).launch, "");
  assert.equal(ask(model([seat("alice", { used: 20, acct: "wsl" })])).launch, "", "before it has a folder: the default one");
});

test("without a place it answers for the whole fleet", () => {
  const p = agentPick(model([seat("alice", { used: 20 })]), NOW);
  assert.equal(p.pick, "claude:alice");
});

test("the forecast is empty at the cap, and hands over 10 points before it", () => {
  const samples = [0, 1, 2, 3, 4].map((h): Sample => ({ at: NOW - (4 - h) * H, id: "claude:own", window: "week", usedPct: 40 + 5 * h, resetsAt: NOW + 100 * H }));
  const week = { id: "claude:own", label: "own@example.com", usedPct: 60, resetsAt: NOW + 100 * H };
  const at = (caps?: Record<string, number>): number => ((forecastClaude(samples, [week], NOW, caps === undefined ? {} : { caps })?.emptyAt?.at ?? 0) - NOW) / H;
  assert.equal(Math.round(at(CAPS)), 5, "25 points at 5 an hour");
  assert.equal(Math.round(at()), 8, "40 points");
  const other = { id: "claude:alice", label: "alice@example.com", usedPct: 10, resetsAt: NOW + 120 * H };
  const f = forecastClaude([...samples, read("alice", 10, 120, 2)], [{ ...other }, { ...week, usedPct: 86 }], NOW, { caps: CAPS });
  assert.equal(f?.next, "claude:alice");
});

test("shown: what is really used, and the cap", () => {
  const m = model([seat("own", { used: 87, resetsInH: 20 })]);
  assert.match(paceText(paceReport(m, NOW), (id) => id), /87% used.*agents stop at 85%/);
});

test("config claudeCaps: a percentage by the start of a name; anything else is left out", () => {
  assert.deepEqual(parseConfig('{"claudeCaps":{"own@":85,"x":"9","y":0,"z":101,"":5}}', "/c/config.json").claudeCaps, { "own@": 85 });
  assert.deepEqual(parseConfig(undefined, "/c/config.json").claudeCaps, {});
});
