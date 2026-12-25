import assert from "node:assert/strict";
import { test } from "node:test";
import { useFormats } from "../lib/formats.ts";
import { statusItem, type ViewSpec } from "../lib/view.ts";
import { html } from "../lib/html.ts";
import { NARROW, NORMAL, WIDE } from "../lib/status.ts";
import { usageAlerts } from "./alerts.ts";
import { acct, fleet, H, NOW, probe, week } from "./fixture.test-util.ts";
import { buildModel, type UsageModel } from "./model.ts";
import { paceReport, paceText } from "./pace.ts";
import { renderPanel } from "./panel.ts";
import { renderText } from "./render.ts";
import { ITEM_CHARS, statusText, statusTone, textWidth } from "./status-line.ts";
import { statusRich } from "./status-rich.ts";
import { MAX_TITLE, statusTooltip, WRAP } from "./tooltip.ts";
import { zaiRefusal } from "./probe.ts";
import { emptyRough, errorWords, leadOf, MARK, rangeRough, readingOf, togetherLasts, usedBar } from "./words.ts";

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
  assert.equal(statusText(m, NOW, NORMAL), "✻ alice ▰▰▰▰▰▱ 86% used · ~3-6h to empty");
  assert.equal(statusText(m, NOW, NARROW), "✻ alice 86% used · ~3-6h to empty", "narrow keeps the name, drops the bar");
  assert.ok(textWidth(statusText(m, NOW, NORMAL)) <= ITEM_CHARS, "fits the 260 px BeagleTerm gives one item");
  assert.equal(statusTone(m, NOW), "bad", "the dot is the lead's: projected empty within six hours");
  assert.equal(statusTone(fleet("hub", 1.5), NOW), "warn", "over pace with time to spare");
});

test("with no projection the state word says how it stands; another host leads with its own account", () => {
  const onTablet = fleet("tablet");
  assert.equal(statusText(onTablet, NOW, NORMAL), "✻ bob ▰▰▰▰▰▱ 96% used · not in use");
  assert.equal(statusTone(onTablet, NOW), undefined, "not in use: no colour, whatever another account does");
  const empty = buildModel([probe("hub", [acct({ id: "claude:carol", label: "carol@example.com", windows: [week(100, "2026-12-25T12:00:00Z")] })])], NOW, "hub");
  assert.equal(statusText(empty, NOW, NORMAL), "✻ carol ▰▰▰▰┃▰▰ 100% used · empty");
  assert.equal(statusTone(empty, NOW), "bad");
});

test("no sign-in here: the most worrying paced account stands in", () => {
  assert.equal(leadOf(fleet("elsewhere"), NOW)?.account.id, "claude:alice");
});

test("wide: every readable account, the lead first, hosts not read said in words", () => {
  const line = statusText(m, NOW, WIDE);
  assert.match(line, /^✻ alice .* {3}✻ bob ▰▰▰▰▰▱ 96% used · not in use {3}◎ Codex dev ▰▱┃▱▱▱▱ 15% used · under pace {3}✻ carol .*100% used · empty/);
  assert.match(line, /◇ opencode zai-coding ▰▱▱▱▱▱ 12% used \(5h\)/, "a pool's window is named");
  assert.match(line, /\(1 host not read\)$/);
  assert.doesNotMatch(line, /[+⚠]\d/, "no bare counts");
});

test("the tooltip: the lead as heading, status line, detail line; then one line per other account; then what it means", () => {
  const t = statusTooltip(m, NOW);
  const [lead, others, tail] = t.split("\n\n");
  assert.equal(lead, [
    "✻ Claude alice · max 20x · hub (here), box1",
    "in use · 86% used · 3.3%/h now",
    "~3-6h to empty, then bob once it resets Tue 00:00 · resets in ~5d",
  ].join("\n"));
  assert.deepEqual(others?.split("\n").slice(0, 4), [
    "Other accounts",
    "✻ Claude bob (use next) · 96% used (4% left) · resets in ~8h",
    "✻ Claude carol · empty · 100% used · resets in ~4d",
    "◎ Codex dev · under pace · 15% used · resets in ~5d",
  ]);
  assert.match(tail ?? "", /^as of Mon 16:00 UTC · box4 not read( · \+\d+ more in the table)?$/m);
  assert.match(tail ?? "", /^3 Claude accounts: all empty in ~4h\+, next refill in ~8h$/m);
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
  assert.match(text, /^use bob · 96% used \(4% left\) · resets Tue 00:00 \(in ~8h\) · the soonest reset with room under its pace$/m);
  assert.match(text, /^claude alice: in use · 86% used · ~3-6h to empty, then bob once it resets Tue 00:00 · resets in ~5d · 3\.3%\/h now$/m);
  assert.match(text, /^claude carol: empty · 100% used · resets Fri 12:00/m);
  assert.match(text, /^expected by now: /m);
  const alerts = usageAlerts(m, NOW, 10).active;
  const pace = alerts.find((a) => a.key === "pace:claude:alice");
  assert.equal(pace?.title, "Claude alice: ~3-6h to empty");
  assert.equal(pace.summary, "86% used · ~3-6h to empty, then bob once it resets Tue 00:00 · resets in ~5d · 3.3%/h now · on box1, hub · times in UTC");
  const table = renderText(m, NOW);
  assert.match(table, /in use · 86% used · ~3-6h to empty, then bob/);
  assert.match(table, /^Claude · use bob · 96% used/m);
  assert.match(table, /▰▰▰▰▰▰▰▰▰▱ week 86% used/);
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
  assert.equal(carol.summary, "resets Fri 12:00 UTC (in ~4d) · on tablet (win)");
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
  assert.equal(seg?.text, "✻ alice 86% used · ~3-6h to empty", "the meter is the bar");
  assert.deepEqual(seg.meter, { value: 86, max: 100 });
  const [lead, others, notes] = r.tooltip ?? [];
  assert.equal(lead?.heading, "✻ Claude alice · max 20x · hub (here), box1");
  assert.deepEqual(lead.rows?.[0], { label: "in use", value: "86% used", tone: "bad", meter: { value: 86, max: 100 } });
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
  assert.match(line, /^✻ avery\S*… ▰▰▰▰▰▱ 86% used · ~3-6h to empty$/, "the bar stays; the name is cut");
  const twelve = statusText({ ...long, accounts: long.accounts.map((a) => (a.id === "claude:alice" ? { ...a, label: "fredericksen@example.com" } : a)) }, NOW, NORMAL);
  assert.equal(twelve, "✻ frede… ▰▰▰▰▰▱ 86% used · ~3-6h to empty");
  assert.ok(textWidth(twelve) <= ITEM_CHARS);
  assert.equal(statusText({ ...long, accounts: long.accounts.map((a) => (a.id === "claude:alice" ? { ...a, label: "bertha@example.com" } : a)) }, NOW, NORMAL),
    "✻ bertha ▰▰▰▰▰▱ 86% used · ~3-6h to empty", "a six-letter name stays whole beside a range");
});

test("a reading is the paced week for Claude and Codex, the tightest window for the rest", () => {
  const by = (id: string) => {
    const a = m.accounts.find((x) => x.id === id);
    if (a === undefined) throw new Error(id);
    return readingOf(a, NOW);
  };
  assert.equal(by("claude:alice").window, "week", "the week decides, not the 5 h window");
  assert.equal(by("claude:alice").expectedPct, undefined, "used one at a time, one Claude account's own line says nothing");
  assert.equal(Math.round(by("codex:pro").expectedPct ?? 0), 25);
  assert.equal(by("agy:ultra").state, undefined, "not paced: no state word");
  assert.equal(by("opencode:zai").usedPct, 12);
  assert.equal(MARK, "┃");
});

test("a range of durations: one unit said once, and one number where both ends round to the same", () => {
  assert.equal(rangeRough(2.8 * H, 6.4 * H), "~3-6h");
  assert.equal(rangeRough(8 * H, 60 * H), "~8h-3d");
  assert.equal(rangeRough(3.9 * H, 4.2 * H), "~4h");
  assert.equal(rangeRough(20 * 60_000, 40 * 60_000), "~20-40m");
});

test("how long all of them last: out for sure, maybe, or not", () => {
  const t = { count: 3, signedIn: 3, old: 0, resetSince: 0, usedPct: 60, linePct: 50, state: "over" } as const;
  assert.equal(togetherLasts({ ...t, out: { from: NOW + 5 * H, at: NOW + 8 * H, to: NOW + 11 * H, refillAt: NOW + 20 * H } }, NOW), "all empty in ~5-11h, next refill in ~20h");
  assert.equal(togetherLasts({ ...t, out: { from: NOW + 30 * H, refillAt: NOW + 40 * H } }, NOW), "enough at this rate; all empty in ~30h if work speeds up");
  assert.equal(togetherLasts({ ...t, out: { from: NOW + 30 * H, at: NOW + 45 * H, refillAt: NOW + 72 * H } }, NOW), "all empty in ~30h+, next refill in ~3d");
  assert.equal(togetherLasts({ ...t, out: { from: NOW + 18 * H, at: NOW + 27 * H, to: NOW + 40 * H, refillAt: NOW + 170 * H, laterRefill: true } }, NOW), "all empty in ~18-40h, next refill after that in ~7d");
  assert.equal(emptyRough({ emptyAt: NOW + 4 * H, emptyFrom: NOW + 3 * H }, NOW), "~3h+", "at a slower rate it lasts to its reset");
  assert.equal(togetherLasts(t, NOW), "enough for the next 7 days, refills included");
  assert.equal(togetherLasts({ ...t, state: "empty", out: { from: NOW, at: NOW, to: NOW, refillAt: NOW + 3 * H } }, NOW), "all empty now, next refill in ~3h");
});

test("before there are readings to forecast from, a Claude account is said against its own pace", () => {
  const one = buildModel([probe("hub", [acct({ id: "claude:a", label: "a@example.com", windows: [week(86, "2026-12-26T11:00:00Z")] })])], NOW, "hub");
  const a = one.accounts[0];
  if (a === undefined) throw new Error("no account");
  assert.equal(readingOf(a, NOW).state, "over pace");
  assert.match(paceText(paceReport(one, NOW), (id) => id), /over pace · 86% used, 44% expected by now/);
});

test("every surface says its times in the viewer's zone and clock, none in UTC", () => {
  useFormats({ locale: "en-US", timeZone: "America/Chicago" });
  try {
    const m = fleet();
    const r = paceReport(m, NOW);
    const said = [renderText(m, NOW), statusTooltip(m, NOW), JSON.stringify(statusRich(m, NOW, WIDE)), paceText(r, (id) => id), renderPanel(m, NOW).value.replaceAll(/ datetime="[^"]*"/g, ""),
      ...usageAlerts(m, NOW, 10).active.map((a) => `${a.title} ${a.summary}`)];
    for (const s of said) assert.doesNotMatch(s, /\d\d:\d\d(:\d\d)?Z|UTC|\b(1[3-9]|2\d):\d\d\b/, s);
    assert.match(said[0] ?? "", /^AI usage · read Mon 10:00 AM CST — /);
    assert.match(said[0] ?? "", /resets Mon 6:00 PM \(in ~8h\)/, "bob's Tuesday 00:00 UTC is Monday evening here");
  } finally {
    useFormats({ locale: "en-GB", timeZone: "UTC" });
  }
});

test("a lapsed sign-in says since when and what renews it, in whatever version's words a host reports it", () => {
  assert.equal(errorWords("access token expired 2026-12-21T09:00Z; no new reading until Claude Code next refreshes it"),
    "the sign-in there lapsed 2026-12-21T09:00Z; it is read again once Claude Code is used with this account, or signed in again");
  assert.equal(errorWords("HTTP 429 (rate limited)"), "HTTP 429 (rate limited)", "any other error stays as it is");
});

test("z.ai's Chinese refusals are said in English, one not known is quoted and called Chinese", () => {
  const plain = "z.ai has no GLM coding plan for this key";
  assert.equal(zaiRefusal("当前用户不存在coding plan"), plain);
  assert.equal(errorWords("no coding plan on this key (z.ai: 当前用户不存在coding plan)"), plain, "from a host that still says it the old way");
  assert.equal(zaiRefusal("系统繁忙"), "z.ai refused the usage lookup; its reason, in Chinese: 系统繁忙");
  assert.equal(zaiRefusal("token invalid"), "token invalid");
});
