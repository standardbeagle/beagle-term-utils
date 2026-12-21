import assert from "node:assert/strict";
import { test } from "node:test";
import { statusItem, type ViewSpec } from "../lib/view.ts";
import { html } from "../lib/html.ts";
import { acct, fleet, NOW, probe, week } from "./fixture.test-util.ts";
import { buildModel } from "./model.ts";
import { textWidth } from "./status-line.ts";
import { MAX_TITLE, statusTooltip, WRAP, wrap } from "./tooltip.ts";

test("lines wrap at spaces within 60 characters", () => {
  const w = wrap("access token expired; usage unknown until Claude Code next refreshes it", 40);
  assert.ok(w.length > 1 && w.every((l) => textWidth(l) <= 40), JSON.stringify(w));
  assert.deepEqual(wrap("short"), ["short"]);
});

test("within the daemon's 500-character bound: other accounts that do not fit are counted, never cut", () => {
  const many = buildModel([probe("hub", Array.from({ length: 14 }, (_, i) =>
    acct({ id: `claude:u${String(i)}`, label: `user${String(i)}@example.com`, windows: [week(40 + i, "2026-12-26T11:00:00Z")] })))], NOW, "hub");
  const t = statusTooltip(many, NOW);
  assert.ok(t.length <= MAX_TITLE, String(t.length));
  for (const line of t.split("\n")) assert.ok(textWidth(line) <= WRAP, line);
  const others = (t.split("\n\n")[1] ?? "").split("\n");
  const shown = others.length - 1;
  assert.ok(shown >= 4 && shown < 13, String(shown));
  assert.match(t, new RegExp(`\\+${String(13 - shown)} more in the table`));
  assert.doesNotMatch(statusTooltip(fleet(), NOW, 10_000), /more in the table/);
});

test("an account not read says so in its place", () => {
  const m = buildModel([probe("hub", [acct({ id: "claude:x", label: "x@example.com", error: "access token expired" })])], NOW, "hub");
  assert.match(statusTooltip(m, NOW), /✻ Claude x · not read/);
});

test("a view's own tooltip is used as given, with no click line of ours (BeagleTerm says what a click does)", () => {
  const spec: ViewSpec<number> = {
    name: "demo", title: "Demo", defaultIntervalS: 15, usage: "", collect: () => Promise.resolve(1),
    text: () => "", body: () => html``, sub: () => "sub", brief: () => "", pin: () => "",
    statusTooltip: () => "head\n\n\u00a0\u00a0detail",
  };
  assert.equal(statusItem(spec, 1, "line", NOW, undefined).title, "head\n\n\u00a0\u00a0detail");
});
