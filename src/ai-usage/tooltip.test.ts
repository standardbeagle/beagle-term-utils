import assert from "node:assert/strict";
import { test } from "node:test";
import { statusItem, type ViewSpec } from "../lib/view.ts";
import { html } from "../lib/html.ts";
import type { Burn } from "./burn.ts";
import type { AccountView, UsageModel } from "./model.ts";
import { textWidth } from "./status-line.ts";
import { statusTooltip, summaryLine, WRAP, wrap } from "./tooltip.ts";

const H = 3_600_000;
const NOW = 1_800_000_000_000;
const NB = "│ ";
const out: Burn = { pctPerHour: 10, spanMs: H, verdict: "out", outAt: NOW + 3 * H };

function acct(tool: AccountView["tool"], label: string, leftPct: number | undefined, extra: Partial<AccountView> = {}): AccountView {
  const windows = leftPct === undefined ? [{ name: "balance", remaining: "$9.76" }] : [{ name: "week", usedPct: 100 - leftPct, resetsAt: NOW + 50 * H }];
  return {
    tool, id: `${tool}:${label}`, label, where: "wsl", windows, hosts: ["hub"],
    ...(leftPct === undefined ? {} : { leftPct, binding: windows[0] }), ...extra,
  };
}

const m: UsageModel = {
  at: NOW,
  accounts: [
    acct("claude", "alice@example.com", 66),
    acct("codex", "dev@example.com", 30, { burn: out }),
    acct("opencode", "deepseek", undefined, { plan: "pay as you go" }),
    acct("agy", "g@example.com", 5),
    acct("claude", "carol@example.com", undefined, { error: "access token expired; usage unknown until Claude Code next refreshes it" }),
  ],
  hostErrors: [{ host: "winbox", error: "unreachable: timed out" }],
  hostsProbed: 3,
  hosts: [{ host: "hub" }],
};

test("a summary line, then one block per account, worst first, blank lines between, failures and hosts last", () => {
  const blocks = statusTooltip(m, NOW, 10_000).split("\n\n");
  assert.equal(blocks[0], "5 accounts on 3 hosts · 1 low · 1 runs out before its reset\n1 host not read");
  assert.deepEqual(blocks.map((b) => b.split("\n")[0]), [
    "5 accounts on 3 hosts · 1 low · 1 runs out before its reset",
    "◎ Codex · ChatGPT · dev@example.com",
    "◆ agy · Antigravity · g@example.com",
    "✻ Claude · alice@example.com",
    "◇ opencode providers · deepseek (pay as you go)",
    "✻ Claude · carol@example.com",
    "Not read",
  ]);
});

test("detail lines hang off a │ rule (the daemon drops leading whitespace): windows with bar, left and reset; the rate under them", () => {
  const codex = statusTooltip(m, NOW, 10_000).split("\n\n")[1]?.split("\n") ?? [];
  assert.deepEqual(codex.slice(1), [`${NB}week ▰▰▰▰▱ 30% left · resets in 2d 2h`, `${NB}out in ~3h · 10%/h`]);
  assert.match(statusTooltip(m, NOW, 10_000), new RegExp(`${NB}balance · \\$9\\.76`));
  assert.match(statusTooltip(m, NOW, 10_000), new RegExp(`${NB}winbox: unreachable: timed out`));
});

test("every line fits in 60 characters; a long one wraps under its own indent", () => {
  for (const line of statusTooltip(m, NOW, 10_000).split("\n")) assert.ok(textWidth(line) <= WRAP, line);
  const w = wrap(`${NB}! access token expired; usage unknown until Claude Code next refreshes it`, 40);
  assert.ok(w.length > 1);
  assert.ok(w.every((l) => l.startsWith(NB)), JSON.stringify(w));
  assert.deepEqual(wrap("short"), ["short"]);
});

test("within the daemon's 500-character bound: blocks that do not fit are counted, never cut", () => {
  const many: UsageModel = { ...m, hostErrors: [], accounts: Array.from({ length: 12 }, (_, i) => acct("claude", `user${String(i)}@example.com`, 50 + i)) };
  const t = statusTooltip(many, NOW);
  assert.ok(t.length <= 500, String(t.length));
  const shown = t.split("\n\n").filter((b) => b.startsWith("✻")).length;
  assert.ok(shown >= 4 && shown < 12, String(shown));
  assert.ok(t.endsWith(`+${String(12 - shown)} more · click for the full table`), t);
  assert.equal(statusTooltip(m, NOW, 10_000).includes("more · click"), false);
});

test("the summary counts only what it can say", () => {
  assert.equal(summaryLine({ ...m, accounts: [acct("claude", "a", 50)], hostErrors: [], hostsProbed: 1 }), "1 account on 1 host");
});

test("a view's own tooltip is used as given, with no click line of ours (BeagleTerm says what a click does)", () => {
  const spec: ViewSpec<number> = {
    name: "demo", title: "Demo", defaultIntervalS: 15, usage: "", collect: () => Promise.resolve(1),
    text: () => "", body: () => html``, sub: () => "sub", brief: () => "", pin: () => "",
    statusTooltip: () => "head\n\n\u00a0\u00a0detail",
  };
  assert.equal(statusItem(spec, 1, "line", NOW, undefined).title, "head\n\n\u00a0\u00a0detail");
});

test("a refilling window says so, with no negative rate", () => {
  const refill: UsageModel = { ...m, hostErrors: [], accounts: [acct("agy", "g@example.com", 98, { burn: { pctPerHour: -1.2, spanMs: H, verdict: "ok" } })] };
  const t = statusTooltip(refill, NOW, 10_000);
  assert.match(t, /│ refilling$/m);
  assert.doesNotMatch(t, /-1\.2|%\/h/);
});
