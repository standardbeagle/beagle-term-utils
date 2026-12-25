import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { acct, H, NOW, probe, week } from "./fixture.test-util.ts";
import { afterRound, ALL, ASK_EVERY_MS, asked, BACK_OFF_MS, MAX_WAIT_MS, readAsks, skips, writeAsks } from "./gate.ts";
import { claude, NOT_ASKED, retryAfterMs } from "./probe.ts";

const NONE = { roundAt: 0, until: {} };
const read = acct({ id: "claude:a", windows: [week(40, "2026-12-26T11:00:00Z")] });
const refused = acct({ id: "claude:a", error: "HTTP 429: rate_limit_error" });
const expired = acct({ id: "claude:a", error: "access token expired 2026-12-21T10:00Z; no new reading until Claude Code next refreshes it" });

test("an account read is left alone for a while, one refused for longer, whatever the other hosts said", () => {
  const ok = afterRound(NONE, [probe("x", [expired]), probe("hub", [read])], NOW);
  assert.deepEqual(skips(ok, NOW + ASK_EVERY_MS - 1), ["claude:a"]);
  assert.deepEqual(skips(ok, NOW + ASK_EVERY_MS), []);
  const no = afterRound(NONE, [probe("x", [expired]), probe("hub", [refused])], NOW);
  assert.deepEqual(skips(no, NOW + BACK_OFF_MS - 1), ["claude:a"]);
  assert.deepEqual(skips(no, NOW + BACK_OFF_MS), []);
});

test("a refusal that says how long to wait is obeyed, and never shortens the wait", () => {
  const until = (retry: number) => afterRound(NONE, [probe("hub", [{ ...refused, retryAfterMs: retry }]), probe("x", [refused])], NOW).until;
  assert.deepEqual(until(3 * H), { "claude:a": NOW + 3 * H });
  assert.deepEqual(until(1_000), { "claude:a": NOW + BACK_OFF_MS });
  assert.deepEqual(until(1000 * 24 * H), { "claude:a": NOW + MAX_WAIT_MS }, "a nonsense wait ends");
});

test("the wait a refused lookup asks for reaches the gate, whatever the host's clock says", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "probe-"));
  try {
    writeFileSync(join(dir, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "made-up" } }));
    writeFileSync(join(dir, "state.json"), JSON.stringify({ oauthAccount: { accountUuid: "a" } }));
    // The answer's clock is days behind this host's; the date form counts from the answer's.
    const headers = { date: new Date(NOW).toUTCString(), "retry-after": new Date(NOW + 3 * H).toUTCString() };
    t.mock.method(globalThis, "fetch", () => Promise.resolve(new Response("{}", { status: 429, headers })));
    const a = await claude({ dir, state: join(dir, "state.json"), where: "wsl" });
    assert.ok(a !== undefined);
    assert.deepEqual(afterRound(NONE, [probe("hub", [a])], NOW).until, { "claude:a": NOW + 3 * H });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an answer without limits is no reading: it says what it held, and the next lookup waits as after one", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "probe-"));
  try {
    writeFileSync(join(dir, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "made-up" } }));
    writeFileSync(join(dir, "state.json"), JSON.stringify({ oauthAccount: { accountUuid: "empty" } }));
    t.mock.method(globalThis, "fetch", () => Promise.resolve(new Response(JSON.stringify({ five_hour: null, plan: "secret-value" }))));
    const a = await claude({ dir, state: join(dir, "state.json"), where: "wsl" });
    assert.equal(a?.error, "the usage answer holds no limits; its fields: five_hour (null), plan");
    assert.deepEqual(a.windows, []);
    assert.deepEqual(afterRound(NONE, [probe("hub", [a])], NOW).until, { "claude:empty": NOW + ASK_EVERY_MS });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Retry-After is seconds or a date; nothing usable is no wait of its own", () => {
  assert.equal(retryAfterMs("3600", NOW), H);
  assert.equal(retryAfterMs(new Date(NOW + H).toUTCString(), NOW), H);
  for (const none of [null, "", "0", "soon", new Date(NOW - H).toUTCString()]) assert.equal(retryAfterMs(none, NOW), undefined);
});

test("a round that did not ask leaves the wait as it was; an expired token or a network error sets none", () => {
  const before = { roundAt: 0, until: { "claude:a": NOW + H } };
  assert.deepEqual(afterRound(before, [probe("hub", [acct({ id: "claude:a", error: NOT_ASKED })])], NOW), before);
  assert.deepEqual(afterRound(NONE, [probe("hub", [expired])], NOW), NONE);
  assert.deepEqual(afterRound(NONE, [probe("hub", [acct({ id: "claude:a", error: "fetch failed" })])], NOW), NONE);
});

test("a reset ends the wait", () => {
  const soon = acct({ id: "claude:a", windows: [week(97, "2026-12-21T16:05:00Z")] });
  assert.deepEqual(skips(afterRound(NONE, [probe("hub", [soon])], NOW), NOW + 5 * 60_000), []);
});

test("another host asks only for what was not answered, and a second collection asks for nothing meanwhile", () => {
  assert.deepEqual(asked([probe("hub", [read])]), ["claude:a"]);
  assert.deepEqual(asked([probe("hub", [refused])]), ["claude:a"]);
  assert.deepEqual(asked([probe("hub", [expired])]), []);
  assert.deepEqual(skips({ roundAt: NOW - 5_000, until: {} }, NOW), [ALL]);
  assert.deepEqual(skips({ roundAt: NOW - 2 * 60_000, until: {} }, NOW), [ALL], "this host's minute and then the others' are one collection");
  assert.deepEqual(skips({ roundAt: NOW - 10 * 60_000, until: {} }, NOW), [], "a collection that died does not block the next");
});

test("the record survives a write, and a missing or broken file is an empty one", () => {
  const dir = mkdtempSync(join(tmpdir(), "gate-"));
  try {
    const f = join(dir, "s", "asks.json");
    assert.deepEqual(readAsks(f), NONE);
    writeAsks({ roundAt: 3, until: { "claude:a": 9 } }, f);
    assert.deepEqual(readAsks(f), { roundAt: 3, until: { "claude:a": 9 } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
