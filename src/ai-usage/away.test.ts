import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyOp, type AlertBook, planAlerts } from "../lib/alerts.ts";
import { usageAlerts } from "./alerts.ts";
import type { Sample } from "./burn.ts";
import { buildModel, withBurn, type UsageModel } from "./model.ts";
import { recordNames } from "./names.ts";
import { paceReport } from "./pace.ts";
import { renderPanel } from "./panel.ts";
import { NOT_ASKED } from "./probe.ts";
import { renderText, statusDetail } from "./render.ts";
import { prune, samplesOf } from "./samples.ts";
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
const GONE_LINE = /98% used, last read .{3} \d\d:\d\d \(~25h ago\), not signed in · resets .{3} \d\d:\d\d \(in ~10h\)/;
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
    // The panel's times are elements the page makes the reader's own.
    assert.match(text.replaceAll(/<\/?time[^>]*>/g, ""), GONE_LINE, name);
    // The tooltip says the two read last and counts the rest.
    assert.match(text, name === "tooltip" ? /\+2 more without a live reading/ : /frank/, name);
    if (name !== "tooltip") assert.match(text, /never read, not signed in/, name);
  }
  assert.match(statusText(m, NOW, 200), /erin 98% used ~25h ago/);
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
    assert.deepEqual([...recordNames(m, [], join(dir, "names.json")).values()], ["dana@example.com"], "only what a host reported is recorded");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the only room under pace is on a nearly empty account: the roomier one is used, and nothing is said over pace", () => {
  const m = buildModel([probe("hub", [
    acct({ id: "claude:low", windows: [week(92, "2026-12-21T17:00:00Z")] }),
    acct({ id: "claude:half", windows: [week(60, "2026-12-27T12:00:00Z")] }),
  ])], NOW, "hub");
  const report = paceReport(withBurn(m, [], NOW), NOW);
  assert.equal(report.pick, "claude:half");
  assert.equal(report.overPace, false);
});

test("two signed-out accounts of one login are both listed; a token's old id is not listed beside the new one", () => {
  const ids = ["codex:11111111-0000-4000-8000-000000000002", "codex:33333333-0000-4000-8000-000000000004"];
  const m = withBurn(buildModel([], NOW), [], NOW, { known: new Map(ids.map((id) => [id, "erin@example.com"])) });
  assert.equal(m.accounts.length, 2);
  const old = withBurn(buildModel([probe("hub", [acct({ id: "claude:0123456789ab", label: "erin@example.com" })])], NOW), [], NOW,
    { known: new Map([["claude:ba9876543210", "erin@example.com"]]) });
  assert.equal(old.accounts.length, 1);
});

test("the last reading of an account outlives the record's age limit", () => {
  const old: Sample = { at: NOW - 90 * DAY, id: `claude:${GONE}`, window: "week", usedPct: 71 };
  assert.deepEqual(prune([old], NOW), [old]);
});

test("many signed-out accounts do not push the tooltip past its bound", () => {
  const known = new Map(Array.from({ length: 9 }, (_, i) => [`claude:${String(i)}0000000-0000-4000-8000-000000000000`, `p${String(i)}@example.com`]));
  const m = withBurn(buildModel([probe("hub", [acct({ id: "claude:dana", windows: [week(40, "2026-12-26T11:00:00Z")] })])], NOW, "hub"), [], NOW, { known });
  const text = statusTooltip(m, NOW);
  assert.ok(text.length <= 500, String(text.length));
  assert.match(text, /\+7 more without a live reading/);
  assert.match(text, /as of /);
});

const LIMITED = "HTTP 429: rate_limit_error (Rate limited. Please try again later.)";
const EMPTY = "the usage answer holds no limits; its fields: five_hour (null)";
const EXPIRED = "access token expired 2026-12-18T01:00Z; no new reading until Claude Code next refreshes it";
const reading = (minutesAgo: number, resetsAt = NOW + 3 * DAY): Sample[] => [
  { at: NOW - minutesAgo * 60_000, id: "claude:dana", window: "week", usedPct: 60, resetsAt },
  { at: NOW - minutesAgo * 60_000, id: "claude:dana", window: "Fable \u00b7 week", usedPct: 100, resetsAt },
];
/** One account: its token has run out on the first host, and the provider refuses the second as too frequent. */
const limited = (samples: Sample[], error = LIMITED): UsageModel => withBurn(buildModel([
  probe("first", [acct({ id: "claude:dana", label: "dana@example.com", error: EXPIRED })]),
  probe("hub", [acct({ id: "claude:dana", label: "dana@example.com", error })]),
], NOW, "hub"), samples, NOW, { known: new Map([["claude:dana", "dana@example.com"]]) });

test("a read refused as too frequent keeps a recent reading in use, and says how old it is", () => {
  const m = limited(reading(9));
  const report = paceReport(m, NOW);
  assert.equal(report.pick ?? report.fallback, "claude:dana");
  assert.equal(m.accounts[0]?.leftPct, 40, "the week binds, not Fable's share");
  const text = renderText(m, NOW);
  assert.match(text, /read ~9m ago: usage lookups are rate-limited now, sessions are not/);
  assert.doesNotMatch(text, /no Claude account has a live reading|access token expired|sign-in lapsed/);
  assert.deepEqual(samplesOf(m), [], "an old reading is not recorded as a new one");
  const again = withBurn(m, reading(9), NOW + 2 * 3_600_000, { known: new Map([["claude:dana", "dana@example.com"]]) });
  assert.equal(again.accounts[0]?.held, undefined, "it stands for half an hour, not for ever");
  assert.notEqual(again.accounts[0]?.away, undefined);
});

test("an old reading, one from before a reset, or another failure does not stand for now", () => {
  for (const m of [limited(reading(31)), limited(reading(9, NOW - 60_000)), limited(reading(9), "HTTP 401 (sign-in rejected)")]) {
    assert.equal(m.accounts[0]?.held, undefined);
    assert.equal(m.accounts[0]?.leftPct, undefined);
  }
  assert.match(renderText(limited(reading(61)), NOW), /usage lookups rate-limited/, "the sign-in that was tried says why");
});

test("a signed-in account nobody could read for over half an hour raises one notice, until it is read again", () => {
  const stale = (m: UsageModel): string[] => usageAlerts(m, NOW, 10).active.filter((a) => a.key.startsWith("stale:")).map((a) => `${a.title} | ${a.summary}`);
  for (const error of [LIMITED, NOT_ASKED, "fetch failed"]) {
    assert.match(stale(limited(reading(31), error)).join(), /^Claude dana: usage unknown, it may be nearly empty \| 60% used, last read .* \(~31m ago\)/, error);
  }
  assert.deepEqual(stale(limited(reading(29), NOT_ASKED)), [], "between two lookups a recent reading stands");
  assert.deepEqual(stale(limited(reading(29), EMPTY)), [], "and so it does when the answer held no limits");
  assert.equal(stale(limited(reading(31), EMPTY)).length, 1);
  assert.deepEqual(stale(limited(reading(300), EXPIRED)), [], "no session is using an expired sign-in");
  assert.deepEqual(stale(view()), [], "nor one signed out of");

  let book: AlertBook = {};
  const refresh = (m: UsageModel): string[] => {
    const r = usageAlerts(m, NOW, 10);
    const ops = planAlerts(book, r.active, r.followUp, r.unsure);
    for (const op of ops) book = applyOp(book, op, NOW, "n-1", true);
    return ops.map((o) => o.op);
  };
  assert.deepEqual(refresh(limited(reading(31))), ["raise"]);
  assert.deepEqual(refresh(limited(reading(90), NOT_ASKED)), [], "the same gap is said once");
  assert.deepEqual(refresh(limited(reading(200), EXPIRED)), [], "still unknown when its token runs out meanwhile");
  assert.deepEqual(refresh(limited(reading(1))), ["clear"]);
});
