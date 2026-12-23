import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { usageAlerts } from "./alerts.ts";
import type { Sample } from "./burn.ts";
import { buildModel, withBurn, type UsageModel } from "./model.ts";
import { recordNames } from "./names.ts";
import { paceReport } from "./pace.ts";
import { renderPanel } from "./panel.ts";
import { renderText, statusDetail } from "./render.ts";
import { samplesOf } from "./samples.ts";
import { statusRich } from "./status-rich.ts";
import { statusText } from "./status-line.ts";
import { statusTooltip } from "./tooltip.ts";
import { acct, NOW, probe, week } from "./fixture.test-util.ts";

const H = 3_600_000;
const GONE = "a81c371f-0000-4000-8000-000000000001";
const DAY = 24 * H;

/** dana is signed in; erin was, and is signed in nowhere now; frank only has a remembered name. */
function view(now: number = NOW, hostDown = false): UsageModel {
  const m = buildModel([
    probe("hub", [acct({ id: "claude:dana", label: "dana@example.com", windows: [week(40, "2026-12-26T11:00:00Z")] })]),
    ...(hostDown ? [{ host: "box9", error: "unreachable" }] : []),
  ], now, "hub");
  const read: Sample[] = [
    { at: NOW - 25 * H, id: `claude:${GONE}`, window: "week", usedPct: 98, resetsAt: NOW + 10 * H },
    { at: NOW - 40 * H, id: "codex:11111111-0000-4000-8000-000000000002", window: "week", usedPct: 12, resetsAt: NOW + 50 * H },
    { at: NOW - 40 * H, id: "agy:gina@example.com", window: "week", usedPct: 30 },
    { at: NOW - 40 * H, id: "claude:0123456789ab", window: "week", usedPct: 30 },
  ];
  const known = new Map([[`claude:${GONE}`, "erin@example.com"], ["claude:22222222-0000-4000-8000-000000000003", "frank@example.com"], ["claude:dana", "dana@example.com"]]);
  return withBurn(m, read, now, { known });
}
const GONE_LINE = /98% used, last read .{3} \d\d:\d\dZ, not signed in · resets .{3} \d\d:\d\dZ \(in ~10h\)/;
const away = (m: UsageModel): string[] => m.accounts.filter((a) => a.away !== undefined).map((a) => a.label).sort();

test("every remembered account is listed, signed in or not; a token's hash is not an account", () => {
  const m = view();
  assert.deepEqual(away(m), ["11111111", "erin@example.com", "frank@example.com", "gina@example.com"]);
  assert.equal(m.accounts.length, 5);
  assert.deepEqual(away(JSON.parse(JSON.stringify(m)) as UsageModel), away(m), "--json carries them");
  assert.deepEqual(away(withBurn(m, [], NOW)), [], "decided again from what is remembered, never carried over");
  assert.ok(samplesOf(m).every((s) => s.id === "claude:dana"), "an old reading is not recorded as a new one");
});

test("every view says a signed-out account's last reading, when it was read and when it refills", () => {
  const m = view();
  const views = {
    text: renderText(m, NOW),
    tooltip: statusTooltip(m, NOW).replaceAll("\n", " "),
    rich: JSON.stringify(statusRich(m, NOW, 200)),
    detail: statusDetail(m, NOW).join("\n"),
    panel: renderPanel(m, NOW).value,
    pace: JSON.stringify(paceReport(m, NOW)),
  };
  for (const [name, text] of Object.entries(views)) {
    assert.match(text, GONE_LINE, name);
    assert.match(text, /frank/, name);
    assert.match(text, /no usage recorded/, name);
  }
  assert.match(statusText(m, NOW, 200), /erin not signed in/);
});

test("past its refill it is said to have refilled unread, never 0 %", () => {
  const later = view(NOW + 2 * DAY);
  const text = renderText(later, NOW + 2 * DAY);
  assert.match(text, /98% used, last read .*, not signed in · should have reset .*; not read since/);
  assert.doesNotMatch(text, /\b0% used/);
  assert.match(renderText(view(NOW, true), NOW), /98% used, last read .*, not found on the hosts read/);
});

test("a signed-out account is never picked, paced or alerted about", () => {
  const m = view();
  const report = paceReport(m, NOW);
  assert.equal(report.pick, "claude:dana");
  assert.equal(report.accounts.filter((a) => a.pace !== undefined).length, 1);
  assert.doesNotMatch(JSON.stringify(usageAlerts(m, NOW, 90)), /erin/);
  const dir = mkdtempSync(join(tmpdir(), "away-"));
  try {
    assert.deepEqual([...recordNames(m, join(dir, "names.json")).values()], ["dana@example.com"], "only what a host reported is recorded");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
