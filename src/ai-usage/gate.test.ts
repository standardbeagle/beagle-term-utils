import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { acct, H, NOW, probe, week } from "./fixture.test-util.ts";
import { afterRound, ALL, ASK_EVERY_MS, asked, BACK_OFF_MS, readAsks, skips, writeAsks } from "./gate.ts";
import { NOT_ASKED } from "./probe.ts";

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
