import assert from "node:assert/strict";
import { test } from "node:test";
import { acct, fleet, H, NOW, probe, week } from "./fixture.test-util.ts";
import { buildModel, withBurn } from "./model.ts";
import { HOLIDAY_RESET_ENDS, parseNotes } from "./notes.ts";
import { renderPanel, unusedAtRefill } from "./panel.ts";
import { readingOf } from "./words.ts";

const notes = parseNotes(JSON.stringify({ holidayReset: { "bob@example.com": "unused", "carol@example.com": "used", "x@y": "maybe" } }));

test("use now: the pace pick by name, why, and its refill in the reader's local time", () => {
  const html = renderPanel(fleet(), NOW).value;
  const use = html.slice(html.indexOf('<section class="use'), html.indexOf("</section>"));
  assert.match(use, /<span class="eyebrow">Use now · Claude<\/span><b class="use-n" title="bob@example.com">bob<\/b>/);
  assert.match(use, /<b>96% used<\/b> · refills <time data-local="/);
  assert.match(use, /This host \(hub\) is on <b>alice<\/b>, 86% used; it runs out in ~3-6h /, "and what it is switching away from");
  assert.match(use, /<b>3 Claude accounts together: 94% used, 69% expected by now<\/b>: all empty in ~4h\+, next refill in ~8h /, "one answer for all of them");
});

test("no Claude account has room: still says how long until there is", () => {
  const m = buildModel([probe("hub", ["a", "b"].map((x) => acct({ id: `claude:${x}`, label: `${x}@example.com`, windows: [week(100, "2026-12-24T16:00:00Z")] })))], NOW, "hub");
  const at = (h: number) => m.accounts.map((a) => ({ at: NOW - h * H, id: a.id, window: "week", usedPct: 100, resetsAt: Date.parse("2026-12-24T16:00:00Z") }));
  const html = renderPanel(withBurn(m, [...at(1), ...at(0)], NOW), NOW).value;
  assert.match(between(html, '<section class="use', "</section>"), /No Claude account has room.*2 Claude accounts together: 100% used.*all empty now, next refill in ~3d/s);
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
  assert.match(lines[0] ?? "", /^bad: alice runs out in ~3-6h est., then bob once it resets Tue 00:00$/, "the most urgent first: alice is empty in 4h, as the item's red dot says");
  assert.match(lines[1] ?? "", /^bad: carol is empty until /);
  assert.ok(lines.some((l) => l.startsWith("info: Goes unused at the current rate est.agy dev~100%at its refill ")), lines.join("\n"));
  assert.match(lines.at(-1) ?? "", /^info: One-time holiday reset not yet used: bob; use by Fri 07:59, or it's lost$/, "one closing line; a used reset is not listed");
});

test("the holiday reset line: gone after the deadline; an account signed in nowhere is still named", () => {
  const erin = parseNotes(JSON.stringify({ holidayReset: { "erin@example.com": "unused" } }));
  assert.equal(HOLIDAY_RESET_ENDS, Date.parse("2026-12-25T02:00:00-06:00"), "11:59 pm Pacific is 1:59 am Central");
  const text = (now: number): string => renderPanel(fleet(), now, { notes: erin }).value.replace(/<[^>]+>/g, "");
  assert.match(text(HOLIDAY_RESET_ENDS - 1), /not yet used: erin \(not signed in on any host\); use by /);
  assert.doesNotMatch(text(HOLIDAY_RESET_ENDS), /holiday/);
});

test("an account nobody knew gets its row, and its Switch, once it is signed in somewhere", () => {
  const erin = probe("box9", [acct({ id: "claude:erin", label: "erin@example.com", windows: [week(0, "2026-12-26T00:00:00Z")] })]);
  const html = renderPanel(buildModel([erin], NOW, "hub"), NOW, { canSwitch: true }).value;
  assert.match(html, /<span class="nm" title="erin@example.com">erin<\/span>/);
  assert.match(html, /data-action="switch" data-args="\{&#34;account&#34;:&#34;erin@example.com&#34;\}"/);
});

test("accounts with only a balance share one row; an unused allowance has one wording", () => {
  const pay = (label: string, remaining: string) => acct({ id: `opencode:${label}`, tool: "opencode", label, where: "opencode", windows: [{ name: "balance", remaining }] });
  const html = renderPanel(buildModel([probe("hub", [pay("one", "$19.10"), pay("two", "$9.76")])], NOW, "hub"), NOW).value;
  assert.equal(html.match(/class="balances"/g)?.length, 1);
  assert.match(html, /one<\/span> <b>\$19\.10<\/b>.*two<\/span> <b>\$9\.76<\/b>/s);
  assert.doesNotMatch(html, /<tr id=/);
  assert.doesNotMatch(renderPanel(fleet(), NOW, { notes: parseNotes(undefined) }).value, /[Gg]oing unused|lost/);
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
  assert.equal(unusedAtRefill(read("claude:bob"), NOW), undefined, "bob is next: the work goes on there before its refill");
  const alone = buildModel([probe("hub", [acct({ id: "claude:bob", label: "bob@example.com", windows: [week(80, "2026-12-22T00:00:00Z")] })])], NOW, "hub").accounts[0];
  if (alone === undefined) throw new Error("no account");
  assert.deepEqual(unusedAtRefill(readingOf(alone, NOW), NOW), { pct: 16, at: Date.parse("2026-12-22T00:00:00Z") }, "no readings over time: the week's average rate");
  const untouched = buildModel([probe("hub", [acct({ id: "claude:d", label: "d@example.com", windows: [week(0, "2026-12-24T16:00:00Z")] })])], NOW, "hub").accounts[0];
  if (untouched === undefined) throw new Error("no account");
  assert.deepEqual(unusedAtRefill(readingOf(untouched, NOW), NOW), { pct: 100, at: NOW + 72 * H }, "untouched: all of it");
});

const between = (s: string, from: string, to: string): string => s.slice(s.indexOf(from), s.indexOf(to, s.indexOf(from)));

test("graph and text apart: the bars are all in the chart, the words all in the table", () => {
  const html = renderPanel(fleet(), NOW, { notes }).value;
  const chart = between(html, '<section class="chart"', "</section>");
  const details = between(html, '<section class="details"', "</section>");
  assert.equal(html.replace(chart, "").includes('class="meter'), false, "no bar outside the chart");
  assert.equal(chart.match(/class="grp"/g)?.length, details.match(/<tr id=/g)?.length, "the same accounts in both");
  assert.equal(chart.match(/class="grp all"/g)?.length, 1, "and one row for all Claude accounts together");
  assert.doesNotMatch(chart, /<time|data-in=|class="state/, "no times and no states among the bars");
  assert.match(chart, /<span class="wn">week<\/span><span class="meter bad"[^>]*>.*?<\/span><b class="wv">86%<\/b><span class="wn">5h<\/span>/s, "the window that binds first, then the others");
  assert.match(details, /in use<\/span><\/td>\n<td data-h="Runs out"><span class="bad">in ~3-6h<\/span> <span class="muted">· then bob once it resets <time data-local="1797897600000"[^>]*>Tue 00:00<\/time><\/span>/);
  assert.match(details, /under pace<\/span><div class="muted">pace: 25% by now<\/div>/, "Codex keeps its pace");
  assert.match(details, /<div class="muted">5h: <span data-in=/, "the other windows' refills are words too");
  assert.match(html, /<b class="tick" style="left:25%" title="pace: 25% by now"><\/b>/);
  assert.match(html, /<summary>2 hosts<\/summary><div>(hub, box1|box1, hub)<\/div>/);
  assert.doesNotMatch(html, /data-local="NaN"/);
});

test("the Claude accounts come first, the pick first among them; other tools after", () => {
  const html = renderPanel(fleet(), NOW).value;
  const cards = html.slice(html.indexOf('<section class="chart'));
  const at = (label: string): number => cards.indexOf(`<span class="nm" title="${label}">`);
  assert.ok(at("bob@example.com") < at("alice@example.com"), "the pick first");
  assert.ok(at("alice@example.com") < at("carol@example.com"), "then the one in use here");
  for (const block of ["chart", "details"]) {
    const s = between(html, `<section class="${block}"`, "</section>");
    assert.ok(s.indexOf('data-f-tool="codex"') > s.lastIndexOf('data-f-tool="claude"'), block);
  }
});

test("hosts and providers: collapsed at the bottom; a part-time host is asleep, not an error; unread accounts say why", () => {
  const m = buildModel([
    probe("hub", [acct({ id: "claude:a", label: "a@example.com", windows: [week(10, "2026-12-26T00:00:00Z")] }),
      acct({ id: "opencode:glm", tool: "opencode", label: "glm", where: "opencode", error: "no usage reported (no active plan?)" })]),
    { host: "sleepy", error: "unreachable: Connection closed" },
    { host: "down", error: "unreachable: timed out" },
  ], NOW, "hub");
  const html = renderPanel(m, NOW, { partTime: ["sleepy"] }).value;
  assert.match(html, /<details class="more" id="hosts"><summary>Hosts and providers <span class="muted">1 hosts read · 1 asleep · 1 not read · 1 account not read<\/span><\/summary>/);
  assert.match(html, /<span class="host asleep"[^>]*><i><\/i>sleepy <span class="muted">asleep<\/span>/);
  assert.match(html, /<div class="note bad"><b>down<\/b> unreachable: timed out<\/div>/);
  assert.match(html, /<b>opencode glm<\/b> <span class="muted">no usage reported \(no active plan\?\)<\/span>/);
  assert.doesNotMatch(html.slice(0, html.indexOf('<details class="more"')), /opencode glm/, "an unread account is in neither");
  assert.ok(html.indexOf('<details class="more"') > html.indexOf('<section class="details"'));
});

test("a sign-in file that could not be read on a host that was: a note for its place, the host still counts as read", () => {
  const box = { host: "box1", result: { machineId: "box1", hostname: "box1", accounts: [], unread: [
    { where: "wsl", tool: "claude" as const, path: "/h/.claude/.credentials.json", error: "EACCES" },
    { where: "win", tool: "codex" as const, path: "/w/.codex/auth.json", error: "not valid JSON" },
  ] } };
  const html = renderPanel(buildModel([box, { host: "down", error: "timed out" }], NOW, "box1"), NOW).value;
  assert.match(html, /<span class="muted">1 hosts read · 1 not read · sign-ins not read in 2 places<\/span>/);
  assert.match(html, /<div class="note bad"><b>box1<\/b> sign-ins not read: \/h\/\.claude\/\.credentials\.json \(EACCES\)<\/div>/);
  assert.match(html, /<div class="note bad"><b>box1 win<\/b> sign-ins not read: \/w\/\.codex\/auth\.json \(not valid JSON\)<\/div>/);
  assert.equal(html.match(/<div class="note bad"><b>down<\/b>/g)?.length, 1, "a host not read is said once");
});

test("notes: only used or unused is kept; a missing or broken file is no notes", () => {
  assert.deepEqual([...notes.holidayReset], [["bob@example.com", "unused"], ["carol@example.com", "used"]]);
  assert.equal(parseNotes(undefined).holidayReset.size, 0);
  assert.equal(parseNotes("{oops").holidayReset.size, 0);
  assert.equal(H, 3_600_000);
});
