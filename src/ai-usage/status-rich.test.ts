import assert from "node:assert/strict";
import { test } from "node:test";
import { NORMAL, WIDE } from "../lib/status.ts";
import { acct, fleet, NOW, probe, week } from "./fixture.test-util.ts";
import { buildModel } from "./model.ts";
import { MAX_LONG, MAX_ROWS, MAX_SECTIONS, MAX_SEGMENTS, statusRich } from "./status-rich.ts";

test("within BeagleTerm's bounds: what does not fit is counted in a last note", () => {
  const many = buildModel([probe("hub", Array.from({ length: 50 }, (_, i) =>
    acct({ id: `claude:u${String(i)}`, label: `u${String(i)}@example.com`, windows: [week(40, "2026-12-26T11:00:00Z")] })))], NOW, "hub");
  const r = statusRich(many, NOW, WIDE);
  assert.ok((r.segments?.length ?? 0) <= MAX_SEGMENTS);
  const t = r.tooltip ?? [];
  assert.ok(t.length <= MAX_SECTIONS, String(t.length));
  assert.ok(t.reduce((n, s) => n + (s.rows?.length ?? 0), 0) <= MAX_ROWS);
  assert.match(t.at(-1)?.note ?? "", /^\+\d+ more in the table/);
});

test("short and long are the narrow and wide lines; a long one past 160 characters keeps the accounts that fit", () => {
  const r = statusRich(fleet(), NOW, NORMAL);
  assert.equal(r.short, "✻ alice 86% used · ~3-6h to empty");
  assert.match(r.long ?? "", /^✻ alice .*✻ bob .*✻ carol /);
  assert.ok((r.long ?? "").length <= MAX_LONG, "six accounts in words do not fit 160 characters");
  const two = buildModel([probe("hub", [acct({ id: "claude:a", label: "a@example.com", windows: [week(10, "2026-12-26T11:00:00Z")] })])], NOW, "hub");
  assert.match(statusRich(two, NOW, NORMAL).long ?? "", /^✻ a ▰/);
});
