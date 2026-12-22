import assert from "node:assert/strict";
import { test } from "node:test";
import { statusItem, type ViewSpec } from "../lib/view.ts";
import { html } from "../lib/html.ts";
import { NARROW, NORMAL, WIDE } from "../lib/status.ts";
import { usageAlerts } from "./alerts.ts";
import { acct, fleet, NOW, probe, week } from "./fixture.test-util.ts";
import { buildModel, type UsageModel } from "./model.ts";
import { paceReport, paceText } from "./pace.ts";
import { renderText } from "./render.ts";
import { ITEM_CHARS, statusText, statusTone, textWidth } from "./status-line.ts";
import { statusRich } from "./status-rich.ts";
import { MAX_TITLE, statusTooltip, WRAP } from "./tooltip.ts";
import { leadOf, MARK, readingOf, usedBar } from "./words.ts";

const m = fleet();

test("the bar fills with what is used, and ┃ marks what the budget expects used by now", () => {
  assert.equal(usedBar(86, 44), "▰▰▰┃▰▰▱");
  assert.equal(usedBar(15, 25), "▰▱┃▱▱▱▱", "less used than expected: the mark after the fill");
  assert.equal(usedBar(96, 100), "▰▰▰▰▰▱┃", "only an empty account fills every cell");
  assert.equal(usedBar(100, 63), "▰▰▰▰┃▰▰");
  assert.equal(usedBar(3), "▰▱▱▱▱▱", "any use shows");
  assert.equal(usedBar(0), "▱▱▱▱▱▱", "no budget, no mark");
  assert.equal(usedBar(52, 50), "▰▰┃▰▱▱▱", "more used than expected: the mark inside the fill");
});

test("the item is the account this host uses: which, how much used against the mark, and when it runs empty", () => {
  assert.equal(statusText(m, NOW, NORMAL), "✻ alice ▰▰▰┃▰▰▱ 86% used · ~4h to empty");
  assert.equal(statusText(m, NOW, NARROW), "✻ alice 86% used · ~4h to empty", "narrow keeps the name, drops the bar");
  assert.ok(textWidth(statusText(m, NOW, NORMAL)) <= ITEM_CHARS, "fits the 260 px BeagleTerm gives one item");
  assert.equal(statusTone(m, NOW), "bad", "the dot is the lead's: projected empty within six hours");
  assert.equal(statusTone(fleet("hub", 1.5), NOW), "warn", "over pace with time to spare");
});

test("with no projection the state word says how it stands; another host leads with its own account", () => {
  const onTablet = fleet("tablet");
  assert.equal(statusText(onTablet, NOW, NORMAL), "✻ bob ▰▰▰▰▰▱┃ 96% used · on pace");
  assert.equal(statusTone(onTablet, NOW), undefined, "on pace: no colour, whatever another account does");
  const empty = buildModel([probe("hub", [acct({ id: "claude:carol", label: "carol@example.com", windows: [week(100, "2026-12-25T12:00:00Z")] })])], NOW, "hub");
  assert.equal(statusText(empty, NOW, NORMAL), "✻ carol ▰▰▰▰┃▰▰ 100% used · empty");
  assert.equal(statusTone(empty, NOW), "bad");
});

test("no sign-in here: the most worrying paced account stands in", () => {
  assert.equal(leadOf(fleet("elsewhere"), NOW)?.account.id, "claude:alice");
});

test("wide: every readable account, the lead first, hosts not read said in words", () => {
  const line = statusText(m, NOW, WIDE);
  assert.match(line, /^✻ alice .* {3}✻ bob ▰▰▰▰▰▱┃ 96% used · on pace {3}◎ Codex dev ▰▱┃▱▱▱▱ 15% used · under pace {3}✻ carol .*100% used · empty/);
  assert.match(line, /◇ opencode zai-coding ▰▱▱▱▱▱ 12% used \(5h\)/, "a pool's window is named");
  assert.match(line, /\(1 host not read\)$/);
  assert.doesNotMatch(line, /[+⚠]\d/, "no bare counts");
});

test("the tooltip: the lead as heading, status line, detail line; then one line per other account; then what it means", () => {
  const t = statusTooltip(m, NOW);
  const [lead, others, tail] = t.split("\n\n");
  assert.equal(lead, [
    "✻ Claude alice · max 20x · hub (here), box1",
    "over pace · 86% used, 44% expected by now · 3.3%/h now",
    "~4h to empty, est. Mon 20:15Z · resets in ~5d",
  ].join("\n"));
  assert.deepEqual(others?.split("\n").slice(0, 4), [
    "Other accounts",
    "✻ Claude bob (use next) · on pace · 96% used (4% left) · resets in ~8h",
    "✻ Claude carol · empty · 100% used · resets in ~4d",
    "◎ Codex dev · under pace · 15% used · resets in ~5d",
  ]);
  assert.match(tail ?? "", /^as of Mon 16:00Z · box4 not read( · \+\d+ more in the table)?$/m);
  assert.match(tail ?? "", /^┃ expected by now: Claude paced to 5 of 7 days, Codex 7 of 7$/m);
  assert.ok(t.length <= MAX_TITLE);
  for (const line of t.split("\n")) assert.ok(textWidth(line) <= WRAP, line);
});

test("the tooltip counts what does not fit, by name of what it is", () => {
  const t = statusTooltip(m, NOW);
  const shown = (t.split("\n\n")[1] ?? "").split("\n").length - 1;
  const more = m.accounts.length - 1 - shown;
  assert.ok(more === 0 || t.includes(`+${String(more)} more in the table`), t);
});

test("one vocabulary: the pace text, the alert and the table say what the item and tooltip say", () => {
  const text = paceText(paceReport(m, NOW), (id) => id.split(":")[1] ?? id);
  assert.match(text, /^use bob · on pace · 96% used \(4% left\), 100% expected by now · resets Tue 00:00Z \(in ~8h\) · the soonest reset with room under its pace$/m);
  assert.match(text, /^claude alice: over pace · 86% used, 44% expected by now · ~4h to empty, est. Mon 20:15Z · resets in ~5d · 3\.3%\/h now$/m);
  assert.match(text, /^claude carol: empty · 100% used · resets Fri 12:00Z/m);
  assert.match(text, /^expected by now: /m);
  const alerts = usageAlerts(m, NOW, 10).active;
  const pace = alerts.find((a) => a.key === "pace:claude:alice");
  assert.equal(pace?.title, "Claude alice: over pace · ~4h to empty");
  assert.equal(pace.summary, "86% used, 44% expected by now · ~4h to empty, est. Mon 20:15Z · resets in ~5d · 3.3%/h now · on box1, hub");
  const table = renderText(m, NOW);
  assert.match(table, /over pace · 86% used, 44% expected by now · ~4h to empty, est. Mon 20:15Z/);
  assert.match(table, /^Claude · use bob · on pace/m);
  assert.match(table, /▰▰▰▰┃▰▰▰▰▰▱ week 86% used/);
  for (const surface of [statusText(m, NOW, WIDE), statusTooltip(m, NOW), text, table, ...alerts.map((a) => `${a.title} ${a.summary}`)]) {
    // "(4% left)" is the one aside allowed: the pick's room, said beside its "% used".
    assert.doesNotMatch(surface.replace(/ \(\d+% left\)/g, ""), /% left|used up|runs dry|out in|ok to reset|pace \d|refills/, surface);
  }
});

test("no false alarm: a paced account on pace near its reset raises no low alert; an empty one still does", () => {
  const keys = usageAlerts(m, NOW, 10).active.map((a) => a.key).sort();
  assert.deepEqual(keys, ["low:claude:carol", "pace:claude:alice"]);
  const carol = usageAlerts(m, NOW, 10).active.find((a) => a.key === "low:claude:carol");
  assert.equal(carol?.title, "Claude carol: empty");
  assert.equal(carol.summary, "resets Fri 12:00Z (in ~4d) · on tablet (win)");
});

test("the dot is the item's own account: other accounts' alerts and a host not read do not colour it", () => {
  const spec: ViewSpec<UsageModel> = {
    name: "ai-usage", title: "", defaultIntervalS: 1, usage: "", collect: () => Promise.resolve(m),
    text: () => "", body: () => html``, sub: () => "", brief: () => "", pin: () => "",
    statusTone, statusToneOwn: true, unreadable: (x) => x.hostErrors.length > 0,
    alerts: { defaultThreshold: 10, read: usageAlerts },
  };
  assert.equal(statusItem(spec, fleet("tablet"), "x", NOW, undefined).tone, undefined, "carol empty, box4 unread: bob's dot stays clear");
  assert.equal(statusItem(spec, m, "x", NOW, undefined).tone, "bad");
});

test("the rich item says the same: the lead's segment and section first, in used terms", () => {
  const r = statusRich(m, NOW, NORMAL);
  assert.equal(r.segments?.length, 1);
  const [seg] = r.segments ?? [];
  assert.equal(seg?.text, "✻ alice 86% used · ~4h to empty", "the meter is the bar");
  assert.deepEqual(seg.meter, { value: 86, max: 100 });
  const [lead, others, notes] = r.tooltip ?? [];
  assert.equal(lead?.heading, "✻ Claude alice · max 20x · hub (here), box1");
  assert.deepEqual(lead.rows?.[0], { label: "over pace", value: "86% used, 44% expected by now", tone: "bad", meter: { value: 86, max: 100 } });
  assert.equal(others?.heading, "Other accounts");
  const [bob] = others.rows ?? [];
  assert.equal(bob?.label, "✻ Claude bob (use next)");
  assert.match(notes?.note ?? "", /Not read: box4/);
  assert.equal(statusRich(m, NOW, WIDE).segments?.length, 6);
});

test("a long name gives up letters first, then the bar — never the words", () => {
  const long = fleet();
  const renamed = { ...long, accounts: long.accounts.map((a) => (a.id === "claude:alice" ? { ...a, label: "averyveryverylongname@example.com" } : a)) };
  const line = statusText(renamed, NOW, NORMAL);
  assert.ok(textWidth(line) <= ITEM_CHARS, line);
  assert.match(line, /^✻ avery\S*… ▰▰▰┃▰▰▱ 86% used · ~4h to empty$/, "the bar stays; the name is cut");
  const twelve = statusText({ ...long, accounts: long.accounts.map((a) => (a.id === "claude:alice" ? { ...a, label: "fredericksen@example.com" } : a)) }, NOW, NORMAL);
  assert.equal(twelve, "✻ freder… ▰▰▰┃▰▰▱ 86% used · ~4h to empty");
  assert.ok(textWidth(twelve) <= ITEM_CHARS);
  assert.equal(statusText({ ...long, accounts: long.accounts.map((a) => (a.id === "claude:alice" ? { ...a, label: "beatrix@example.com" } : a)) }, NOW, NORMAL),
    "✻ beatrix ▰▰▰┃▰▰▱ 86% used · ~4h to empty", "a seven-letter name keeps its bar");
});

test("a reading is the paced week for Claude and Codex, the tightest window for the rest", () => {
  const by = (id: string) => {
    const a = m.accounts.find((x) => x.id === id);
    if (a === undefined) throw new Error(id);
    return readingOf(a, NOW);
  };
  assert.equal(by("claude:alice").window, "week", "the week decides, not the 5 h window");
  assert.equal(Math.round(by("claude:alice").expectedPct ?? 0), 44);
  assert.equal(by("agy:ultra").state, undefined, "not paced: no state word");
  assert.equal(by("opencode:zai").usedPct, 12);
  assert.equal(MARK, "┃");
});
