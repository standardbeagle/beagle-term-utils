import assert from "node:assert/strict";
import { test } from "node:test";
import { acct, fleet, H, NOW, probe, week } from "./fixture.test-util.ts";
import { buildModel } from "./model.ts";
import { parseNotes } from "./notes.ts";
import { renderPanel, unusedAtRefill } from "./panel.ts";
import { readingOf } from "./words.ts";

const notes = parseNotes(JSON.stringify({ holidayReset: { "bob@example.com": "unused", "carol@example.com": "used", "x@y": "maybe" } }));

test("use now: the pace pick by name, why, and its refill in the reader's local time", () => {
  const html = renderPanel(fleet(), NOW).value;
  const use = html.slice(html.indexOf('<section class="use'), html.indexOf("</section>"));
  assert.match(use, /<span class="eyebrow">Use now · Claude<\/span><b class="use-n" title="bob@example.com">bob<\/b>/);
  assert.match(use, /<b>96% used<\/b> · refills <time data-local="/);
  assert.match(use, /This host \(hub\) is on <b>alice<\/b>, 86% used; it runs out ~/, "and what it is switching away from");
});

test("Switch to this account: only with claude-switch here, never on the account already in use here", () => {
  assert.doesNotMatch(renderPanel(fleet(), NOW).value, /data-action="switch"/, "no claude-switch, no button");
  const html = renderPanel(fleet(), NOW, { canSwitch: true }).value;
  assert.match(html, /data-action="switch" data-args="\{&#34;account&#34;:&#34;bob@example.com&#34;\}"/);
  assert.doesNotMatch(html, /&#34;account&#34;:&#34;alice@example.com&#34;/, "alice is in use on this host (hub)");
  assert.doesNotMatch(html, /&#34;account&#34;:&#34;dev@example.com&#34;/, "only Claude accounts switch");
});

test("heads up: running out before the refill, empty, going to waste soon, a one-time reset unused", () => {
  const html = renderPanel(fleet(), NOW, { notes }).value;
  const heads = html.slice(html.indexOf('<section class="heads"'), html.indexOf("</section>", html.indexOf('<section class="heads"')));
  const lines = [...heads.matchAll(/<li data-l="(\w+)">(.*?)<\/li>/gs)].map((m) => `${m[1] ?? ""}: ${(m[2] ?? "").replace(/<[^>]+>/g, "")}`);
  assert.match(lines[0] ?? "", /^bad: alice runs out ~/, "the most urgent first: alice is empty in 4h, as the item's red dot says");
  assert.match(lines[1] ?? "", /^bad: carol is empty until /);
  assert.ok(lines.some((l) => l.startsWith("info: Going unused at the current rate est.agy dev~100%lost at its refill ")), lines.join("\n"));
  assert.match(lines.at(-1) ?? "", /^note: One-time holiday reset not yet used: bob \(/, "one closing line; a used reset is not listed");
});

test("unused at the refill: what the current rate leaves, nothing when it runs out first or is empty", () => {
  const m = fleet();
  const read = (id: string) => {
    const a = m.accounts.find((x) => x.id === id);
    if (a === undefined) throw new Error(id);
    return readingOf(a, NOW);
  };
  assert.equal(unusedAtRefill(read("claude:alice"), NOW), undefined, "alice runs out first");
  assert.equal(unusedAtRefill(read("claude:carol"), NOW), undefined, "carol is empty");
  assert.deepEqual(unusedAtRefill(read("claude:bob"), NOW), { pct: 4, at: Date.parse("2026-12-22T00:00:00Z") }, "no recent change: the week's average rate");
  const untouched = buildModel([probe("hub", [acct({ id: "claude:d", label: "d@example.com", windows: [week(0, "2026-12-24T16:00:00Z")] })])], NOW, "hub").accounts[0];
  if (untouched === undefined) throw new Error("no account");
  assert.deepEqual(unusedAtRefill(readingOf(untouched, NOW), NOW), { pct: 100, at: NOW + 72 * H }, "untouched: all of it");
});

test("each card: big % used, the meter with its pace tick, where it is signed in as a count with the list behind it", () => {
  const html = renderPanel(fleet(), NOW, { notes }).value;
  assert.match(html, /<div class="big"><b>86%<\/b><span>used<\/span><span class="muted exp">pace: 44% by now<\/span><\/div>/);
  assert.match(html, /<b class="tick" style="left:44%" title="pace: 44% by now"><\/b>/);
  assert.match(html, /<summary>Signed in on 2 hosts<\/summary><div>(hub, box1|box1, hub)<\/div>/);
  assert.doesNotMatch(html, /data-local="NaN"/);
});

test("the Claude cards come first, the pick first among them; other tools after", () => {
  const html = renderPanel(fleet(), NOW).value;
  const cards = html.slice(html.indexOf('<div class="cards'));
  const at = (label: string): number => cards.indexOf(`<span class="nm" title="${label}">`);
  assert.ok(at("bob@example.com") < at("alice@example.com"), "the pick first");
  assert.ok(at("alice@example.com") < at("carol@example.com"), "then the one in use here");
  assert.ok(html.indexOf("Other tools") > html.lastIndexOf('data-f-tool="claude"'));
});

test("hosts and providers: collapsed at the bottom; a part-time host is asleep, not an error; unread accounts say why", () => {
  const m = buildModel([
    probe("hub", [acct({ id: "claude:a", label: "a@example.com", windows: [week(10, "2026-12-26T00:00:00Z")] }),
      acct({ id: "opencode:kimi", tool: "opencode", label: "kimi", where: "opencode", error: "no usage reported (no active plan?)" })]),
    { host: "sleepy", error: "unreachable: Connection closed" },
    { host: "down", error: "unreachable: timed out" },
  ], NOW, "hub");
  const html = renderPanel(m, NOW, { partTime: ["sleepy"] }).value;
  assert.match(html, /<details class="more" id="hosts"><summary>Hosts and providers <span class="muted">1 hosts read · 1 asleep · 1 not read · 1 account not read<\/span><\/summary>/);
  assert.match(html, /<span class="host asleep"[^>]*><i><\/i>sleepy <span class="muted">asleep<\/span>/);
  assert.match(html, /<div class="note bad"><b>down<\/b> unreachable: timed out<\/div>/);
  assert.match(html, /<b>opencode kimi<\/b> <span class="muted">no usage reported \(no active plan\?\)<\/span>/);
  assert.doesNotMatch(html.slice(0, html.indexOf('<details class="more"')), /kimi/, "an unread account is not a card");
  assert.ok(html.indexOf('<details class="more"') > html.indexOf("Other tools") || !html.includes("Other tools"));
});

test("notes: only used or unused is kept; a missing or broken file is no notes", () => {
  assert.deepEqual([...notes.holidayReset], [["bob@example.com", "unused"], ["carol@example.com", "used"]]);
  assert.equal(parseNotes(undefined).holidayReset.size, 0);
  assert.equal(parseNotes("{oops").holidayReset.size, 0);
  assert.equal(H, 3_600_000);
});
