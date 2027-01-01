import assert from "node:assert/strict";
import { test } from "node:test";
import { useFormats } from "../lib/formats.ts";
import { parseMachines, readProbeOutput } from "./collect.ts";
import { bindingWindow, buildModel, dropDuplicateHosts, hereHost, type HostProbe, mergeAccounts, withOwnAnswers } from "./model.ts";
import { renderPanel } from "./panel.ts";
import { agyWindows, claudeWindows, codexWindows, NOT_ASKED, type Account, type ProbeResult } from "./probe.ts";
import { bestOf, brief, hostsText, renderText, toneOf } from "./render.ts";

useFormats({ locale: "en-GB", timeZone: "UTC" });
const NOW = Date.parse("2026-12-18T05:00:00Z");
const H = 3_600_000;

const acct = (over: Partial<Account> & Pick<Account, "id">): Account => ({
  tool: "claude", label: "?", where: "wsl", windows: [], ...over,
});
const host = (name: string, accounts: Account[], machineId = name): HostProbe => ({
  host: name, result: { machineId, hostname: name, accounts } satisfies ProbeResult,
});

test("Claude's usage answer: every window with a utilization, named for people", () => {
  const w = claudeWindows({
    five_hour: { utilization: 34, resets_at: "2026-12-18T07:20:00+00:00" },
    seven_day: { utilization: 52, resets_at: "2026-12-24T02:00:00+00:00", locked_reason: null },
    seven_day_opus: null,
    iguana_necktie: null,
    extra_usage: { is_enabled: false },
  });
  assert.deepEqual(w, [
    { name: "5h", usedPct: 34, resetsAt: Date.parse("2026-12-18T07:20:00Z") },
    { name: "week", usedPct: 52, resetsAt: Date.parse("2026-12-24T02:00:00Z") },
  ]);
});

test("Claude's scoped limits: Fable's weekly allowance is its own window, never the account's binding one", () => {
  const usage = {
    seven_day: { utilization: 92, resets_at: "2026-12-26T11:00:00+00:00" },
    limits: [
      { kind: "weekly_all", group: "weekly", percent: 92, resets_at: "2026-12-26T11:00:00+00:00", scope: null },
      { kind: "weekly_scoped", group: "weekly", percent: 100, resets_at: "2026-12-26T11:00:00+00:00", scope: { model: { id: null, display_name: "Fable" } }, scope_key: "fable" },
    ],
    weekly_scoped_shares: [{ limit_index: 1, used_percent_of_weekly: 50, allowance_percent_of_weekly: 50 }],
  };
  const w = claudeWindows(usage);
  assert.deepEqual(w, [
    { name: "week", usedPct: 92, resetsAt: Date.parse("2026-12-26T11:00:00Z") },
    { name: "Fable · week", usedPct: 100, scope: "fable", resetsAt: Date.parse("2026-12-26T11:00:00Z"), note: "at most 50% of the week" },
  ]);
  // Fable used up does not empty the account: the whole-week window still decides what is left.
  assert.equal(bindingWindow(w)?.name, "week");
});

test("ChatGPT's usage answer: plan windows by length, extra limits, and gated models", () => {
  const w = codexWindows({
    rate_limit: {
      limit_reached: false,
      primary_window: { used_percent: 12, limit_window_seconds: 18_000, reset_at: 1_797_590_000 },
      secondary_window: { used_percent: 38, limit_window_seconds: 604_800, reset_at: 1_797_890_716 },
    },
    additional_rate_limits: [{ limit_name: "codex-max", rate_limit: { limit_reached: true, primary_window: { used_percent: 100, limit_window_seconds: 604_800, reset_at: 1_797_900_000 } } }],
    // a prolite seat sends the key as null
    model_usage: { "gpt-6.3-astra": { available: true }, "gpt-6-sol": { available: false, credits_would_enable: true } },
  });
  assert.deepEqual(w.map((x) => [x.name, x.usedPct, x.note]), [
    ["5h", 12, undefined],
    ["week", 38, undefined],
    ["week · codex-max", 100, "limit reached"],
    ["model gpt-6-sol", undefined, "unavailable; credits would enable it"],
  ]);
  assert.equal(w[1]?.resetsAt, 1_797_890_716_000);
  assert.deepEqual(codexWindows({ rate_limit: { primary_window: null }, additional_rate_limits: null }), []);
});

test("agy's models fold into one pool per family at the most-used model and soonest reset", () => {
  const w = agyWindows({
    "claude-opus-5-5-high": { quotaInfo: { remainingFraction: 1, resetTime: "2026-12-18T09:53:59Z" } },
    "claude-sonnet-5-5-low": { quotaInfo: { remainingFraction: 0.6, resetTime: "2026-12-18T10:00:00Z" } },
    "gemini-3-flash": { quotaInfo: { remainingFraction: 0.9459408, resetTime: "2026-12-18T06:23:23Z" } },
    tab_flash_lite_preview: { quotaInfo: { remainingFraction: 1 } },
  });
  assert.deepEqual(w, [
    { name: "Claude models", usedPct: 40, resetsAt: Date.parse("2026-12-18T09:53:59Z") },
    { name: "Gemini models", usedPct: 5.4, resetsAt: Date.parse("2026-12-18T06:23:23Z") },
  ]);
});

test("the binding window is the one with least left, then the soonest reset", () => {
  assert.equal(bindingWindow([{ name: "balance", remaining: "$3" }]), undefined);
  assert.equal(bindingWindow([
    { name: "5h", usedPct: 37, resetsAt: NOW + 2 * H },
    { name: "week", usedPct: 53, resetsAt: NOW + 100 * H },
    { name: "model x", note: "unavailable" },
  ])?.name, "week");
  assert.equal(bindingWindow([
    { name: "a", usedPct: 50, resetsAt: NOW + 9 * H },
    { name: "b", usedPct: 50, resetsAt: NOW + 1 * H },
  ])?.name, "b");
});

test("an account signed in on several hosts is one row, with the best read and a readable name", () => {
  const week = { name: "week", usedPct: 38, resetsAt: NOW + 80 * H };
  const merged = mergeAccounts([
    host("hub", [acct({ id: "codex:a649", tool: "codex", label: "a6494a8d", where: "opencode", windows: [week] })]),
    host("runner3", [
      acct({ id: "codex:a649", tool: "codex", label: "dev@example.com", where: "cliproxy", error: "HTTP 503" }),
      acct({ id: "claude:u1", label: "team@example.com", windows: [{ name: "week", usedPct: 100 }] }),
    ]),
    host("runner1", [acct({ id: "claude:u1", label: "team@example.com", where: "win", error: "access token expired" })]),
  ]);
  assert.deepEqual(merged.map((a) => [a.id, a.label, a.hosts, a.error, a.leftPct]), [
    ["claude:u1", "team@example.com", ["runner1 win", "runner3"], undefined, 0],
    ["codex:a649", "dev@example.com", ["hub opencode", "runner3 cliproxy"], undefined, 62],
  ]);
});

test("the answer one host got is shown before the silence of a host that was told not to ask", () => {
  const row = (error: string, label: string) => host("h", [acct({ id: "claude:a", label, error })]);
  for (const order of [[row(NOT_ASKED, "a@example.com"), row("HTTP 500", "a")], [row("HTTP 500", "a"), row(NOT_ASKED, "a@example.com")]]) {
    const [a] = mergeAccounts(order);
    assert.equal(a?.error, "HTTP 500");
    assert.equal(a.label, "a@example.com");
  }
});

test("accounts sort by tool, then readable before failed, then most headroom", () => {
  const merged = mergeAccounts([host("h", [
    acct({ id: "o", tool: "opencode", label: "go" }),
    acct({ id: "c1", label: "low", windows: [{ name: "week", usedPct: 90 }] }),
    acct({ id: "c2", label: "broken", error: "expired" }),
    acct({ id: "c3", label: "high", windows: [{ name: "week", usedPct: 10 }] }),
    acct({ id: "x", tool: "codex", label: "gpt" }),
  ])]);
  assert.deepEqual(merged.map((a) => a.label), ["high", "low", "broken", "gpt", "go"]);
});

test("sign-in files that could not be read: one host error per place; the host itself was read", () => {
  const box: HostProbe = { host: "box1", result: { machineId: "box1", hostname: "box1", accounts: [acct({ id: "claude:a" })], unread: [
    { where: "wsl", tool: "claude", path: "/h/.claude-accounts", error: "EACCES" },
    { where: "win", tool: "claude", path: "/w/.claude/.credentials.json", error: "EACCES" },
    { where: "win", tool: "codex", path: "/w/.codex/auth.json", error: "not valid JSON" },
    { where: "acct:second", tool: "claude", path: "/h/second/.claude.json", error: "EIO" },
  ] } };
  const m = buildModel([box, { host: "down", error: "unreachable" }], NOW);
  assert.deepEqual(m.hostErrors, [
    { host: "box1", error: "sign-ins not read: /h/.claude-accounts (EACCES)" },
    { host: "box1 win", error: "sign-ins not read: /w/.claude/.credentials.json (EACCES), /w/.codex/auth.json (not valid JSON)" },
    { host: "box1 acct:second", error: "sign-ins not read: /h/second/.claude.json (EIO)" },
    { host: "down", error: "unreachable" },
  ]);
  assert.deepEqual(m.hosts, [{ host: "box1" }, { host: "down", error: "unreachable" }]);
  assert.equal(m.accounts.length, 1, "what was read stays");
});

test("this host's own probe stands in only when no machines.txt row reached it", () => {
  const local = host("hub-laptop", [], "m-hub");
  assert.deepEqual(dropDuplicateHosts(local, [host("hub", [], "m-hub"), host("runner1", [], "m-b1")]).map((p) => p.host),
    ["hub", "runner1"]);
  assert.deepEqual(dropDuplicateHosts(local, [host("runner1", [], "m-b1")]).map((p) => p.host), ["hub-laptop", "runner1"]);
});

test("this host's own reading is kept when its machines.txt row was told not to ask again", () => {
  const week = [{ name: "week", usedPct: 40 }];
  const refused = "HTTP 429";
  const expired = "access token expired 2026-12-17T21:26Z; no new reading until Claude Code next refreshes it";
  const local = host("hub-laptop", [
    acct({ id: "claude:1", windows: week }), acct({ id: "claude:1", where: "win", error: expired }),
    acct({ id: "claude:2", error: refused }), acct({ id: "claude:3", error: NOT_ASKED }), acct({ id: "claude:4", error: expired }),
  ], "m-hub");
  const silent = (id: string, where = "wsl"): Account => acct({ id, where, error: NOT_ASKED });
  const row = host("hub", [silent("claude:1"), silent("claude:1", "acct:x"), acct({ id: "claude:1", where: "win", error: expired }),
    silent("claude:2"), silent("claude:3"), silent("claude:4")], "m-hub");
  const other = host("runner1", [silent("claude:1")], "m-b1");
  const rows = withOwnAnswers(local, [row, other]);
  assert.deepEqual(rows[0]?.result?.accounts.map((a) => [a.id, a.where, a.error ?? a.windows[0]?.usedPct]), [
    ["claude:1", "wsl", 40], ["claude:1", "acct:x", 40], ["claude:1", "win", expired],
    ["claude:2", "wsl", refused], ["claude:3", "wsl", NOT_ASKED], ["claude:4", "wsl", NOT_ASKED],
  ]);
  assert.deepEqual(rows[1], other);
  const read = buildModel(dropDuplicateHosts(local, rows), NOW).accounts.find((a) => a.id === "claude:1");
  assert.equal(read?.leftPct, 60);
  assert.ok(read.hosts.includes("hub") && read.hosts.includes("runner1"), read.hosts.join(", "));
});

test("the row's own answer stands over this host's", () => {
  const local = host("hub-laptop", [acct({ id: "claude:1", windows: [{ name: "week", usedPct: 40 }] })], "m-hub");
  const row = host("hub", [acct({ id: "claude:1", windows: [{ name: "week", usedPct: 55 }] })], "m-hub");
  assert.deepEqual(withOwnAnswers(local, [row]), [row]);
  assert.deepEqual(withOwnAnswers({ host: "hub-laptop", error: "no node" }, [row]), [row]);
});

test("machines.txt rows and a probe's exit read as a host's result or a reason", () => {
  assert.deepEqual(parseMachines("# c\n\nbox2 box2\nwinbox winbox win\nlonely\nx # y\n"), [
    { label: "box2", target: "box2" },
    { label: "winbox", target: "winbox" },
  ]);
  const ok = readProbeOutput("h", 0, `motd\n${JSON.stringify({ machineId: "m", hostname: "h", accounts: [] })}\n`, "", false);
  assert.equal(ok.result?.machineId, "m");
  assert.match(readProbeOutput("h", 127, "", "bash: line 1: node: command not found", false).error ?? "", /no node/);
  assert.match(readProbeOutput("h", 255, "", "ssh: connect to host h port 22: No route to host", false).error ?? "", /^unreachable: .*No route/);
  assert.match(readProbeOutput("h", null, "", "", true).error ?? "", /no answer/);
});

test("renderings: headroom per tool, hosts compressed, failures shown, names escaped", () => {
  const m = buildModel([
    host("box1", [
      acct({ id: "claude:1", label: "team@example.com", plan: "max 20x", windows: [{ name: "week", usedPct: 100, resetsAt: NOW + 7 * H }] }),
      acct({ id: "claude:2", label: "<b>me</b>@example.com", windows: [{ name: "5h", usedPct: 37, resetsAt: NOW + 2 * H }, { name: "week", usedPct: 53 }] }),
      acct({ id: "agy:1", tool: "agy", label: "g@example.com", windows: [{ name: "Gemini models", usedPct: 5 }] }),
    ]),
    { host: "winbox", error: "no node on this host (install node >= 26 there)" },
  ], NOW);
  assert.equal(bestOf(m, "claude")?.id, "claude:2");
  const text = renderText(m, NOW);
  assert.match(text, /<b>me<\/b>@example.com — box1\n {6}pace unknown · 53% used\n {6}▰▰▰▰▱▱▱▱▱▱ 5h 37% used resets in ~2h/);
  assert.match(text, /team@example.com \[max 20x\] — box1/);
  assert.match(text, /winbox: no node/);
  const html = renderPanel(m, NOW).value;
  assert.equal(brief(m), "claude 53% used · agy 5% used · 1 hosts not read");
  assert.ok(!html.includes("<b>me</b>"), "labels are escaped");
  assert.ok(html.includes("1 not read"));
  assert.match(html, /<tr id="acct-[^"]+" data-row data-f-tool="claude" data-f-host="box1">/);
  assert.deepEqual(m.hosts, [{ host: "box1" }, { host: "winbox", error: "no node on this host (install node >= 26 there)" }]);
  assert.match(html, /data-action="recheck" data-args="\{&#34;host&#34;:&#34;winbox&#34;\}"/);
  assert.match(html, /<select data-filter="tool"><option value="">every tool<\/option><option value="agy">agy<\/option>/);
  assert.equal(hostsText(["box1", "box1 opencode", "box1 win", "runner1 win"]), "box1 (+opencode, win), runner1 (win)");
  assert.deepEqual([toneOf(5), toneOf(20), toneOf(80), toneOf(undefined)], ["bad", "warn", "ok", "muted"]);
});

test("alerts: below 10% left once, again when empty, 'down to N% used' on reset, kept while unread (an unpaced pool)", async () => {
  const { usageAlerts } = await import("./alerts.ts");
  const at = (pct: number) => buildModel([host("runner1", [
    acct({ id: "agy:team", tool: "agy", label: "team@example.com", windows: [{ name: "Claude models", usedPct: 100 - pct, resetsAt: NOW + 7 * H }] }),
  ])], NOW);
  const low = usageAlerts(at(6), NOW, 10).active;
  assert.equal(low.length, 1);
  assert.deepEqual([low[0]?.key, low[0]?.sig, low[0]?.severity], ["low:agy:team", "low", "warning"]);
  assert.match(low[0]?.title ?? "", /agy · Antigravity team: 94% used \(Claude models\)/);
  assert.match(low[0]?.summary ?? "", /^resets \w{3} \d\d:\d\d UTC \(in ~7h\) · on runner1$/);
  const empty = usageAlerts(at(0), NOW, 10).active[0];
  assert.deepEqual([empty?.sig, empty?.severity], ["empty", "error"]);
  const back = usageAlerts(at(100), NOW, 10);
  assert.equal(back.active.length, 0);
  assert.match(back.followUp("low:agy:team", { sig: "empty", title: "", at: 0 })?.title ?? "", /down to 0% used/);
  const unread = usageAlerts(buildModel([{ host: "runner1", error: "unreachable: x" }], NOW), NOW, 10);
  assert.equal(unread.unsure("low:agy:team"), true, "a host not reached clears nothing");
});

test("the pinned line: best account per tool, low ones with their reset, names only where a tool has several", async () => {
  const { pinSummary } = await import("./render.ts");
  const m = buildModel([
    host("box1", [
      acct({ id: "claude:1", label: "team@example.com", windows: [{ name: "week", usedPct: 100, resetsAt: NOW + 7 * H }] }),
      acct({ id: "claude:2", label: "alice@example.com", windows: [{ name: "5h", usedPct: 10 }, { name: "week", usedPct: 53 }] }),
      acct({ id: "codex:1", tool: "codex", label: "c@example.com", windows: [{ name: "5h", usedPct: 38 }] }),
      acct({ id: "agy:1", tool: "agy", label: "g_x@example.com", windows: [{ name: "Gemini models", usedPct: 5 }] }),
    ]),
  ], NOW);
  assert.equal(pinSummary(m, NOW), "**claude** alice 53% used wk · team 100% used wk (resets 7h) │ **codex** 38% used 5h │ **agy** 5% used");
  assert.equal(pinSummary(buildModel([], NOW), NOW), "no accounts read");
});

test("the pinned line and status line lead with the account this host is signed in to, not the fleet's best", async () => {
  const { brief, pinSummary } = await import("./render.ts");
  const probes = [
    host("hub", [acct({ id: "claude:2", label: "alice@example.com", windows: [{ name: "5h", usedPct: 23 }, { name: "week", usedPct: 66 }] })], "m-hub"),
    host("runner3", [
      acct({ id: "claude:1", label: "team@example.com", windows: [{ name: "week", usedPct: 2 }] }),
      acct({ id: "claude:3", label: "carol@example.com", windows: [{ name: "week", usedPct: 100, resetsAt: NOW + 7 * H }] }),
    ], "m-b3"),
  ];
  const local = host("hub-laptop", [], "m-hub");
  const here = hereHost(local, probes);
  assert.equal(here, "hub", "the machines.txt row that reached this machine names it");
  const m = buildModel(probes, NOW, here);
  assert.equal(pinSummary(m, NOW), "**claude** alice 66% used wk · team 2% used wk · carol 100% used wk (resets 7h)");
  assert.equal(brief(m), "claude 66% used");
  const elsewhere = buildModel(probes, NOW, "winbox");
  assert.equal(pinSummary(elsewhere, NOW), "**claude** team 2% used wk · carol 100% used wk (resets 7h)", "no sign-in here: the best leads");
  assert.equal(hereHost(local, [host("runner1", [], "m-b1")]), "hub-laptop");
});

test("the latest-model file reads back as the model it was, and anything else as nothing", async () => {
  const { parseLatest } = await import("./model.ts");
  const m = buildModel([{ host: "a", result: { machineId: "x", hostname: "a", accounts: [] } }, { host: "b", error: "unreachable" }], 5, "a");
  assert.deepEqual(parseLatest(JSON.parse(JSON.stringify(m))), m);
  for (const bad of [null, [], { at: 5 }, { ...m, accounts: [{ label: "x" }] }, { ...m, hosts: "a" }]) {
    assert.equal(parseLatest(bad), undefined, JSON.stringify(bad));
  }
});
