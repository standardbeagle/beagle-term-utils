import assert from "node:assert/strict";
import { test } from "node:test";
import type { Burn } from "./burn.ts";
import type { AccountView, UsageModel } from "./model.ts";
import { accountTone, MAX_ROWS, MAX_SECTIONS, MAX_SEGMENTS, statusRich } from "./status-rich.ts";
import { NARROW, NORMAL, WIDE } from "../lib/status.ts";

const H = 3_600_000;
const NOW = 1_800_000_000_000;

function acct(tool: AccountView["tool"], label: string, leftPct: number | undefined, extra: Partial<AccountView> = {}): AccountView {
  const windows = leftPct === undefined ? [{ name: "balance", remaining: "$9.76" }] : [{ name: "week", usedPct: 100 - leftPct, resetsAt: NOW + 50 * H }];
  return {
    tool, id: `${tool}:${label}`, label, where: "wsl", windows, hosts: ["hub"],
    ...(leftPct === undefined ? {} : { leftPct, binding: windows[0] }), ...extra,
  };
}

const out = (inH: number): Burn => ({ pctPerHour: 10, spanMs: H, verdict: "out", outAt: NOW + inH * H });

const m: UsageModel = {
  at: NOW,
  accounts: [
    acct("claude", "alice@example.com", 66),
    acct("codex", "dev@example.com", 30, { burn: out(3) }),
    acct("agy", "g@example.com", 5),
    acct("claude", "carol@example.com", undefined, { error: "access token expired" }),
  ],
  hostErrors: [{ host: "winbox", error: "unreachable: timed out" }],
  hostsProbed: 3,
  hosts: [{ host: "hub" }],
};

test("one segment per account the line shows, worst first, each with its tone, meter and own tooltip", () => {
  const segs = statusRich(m, NOW, WIDE).segments ?? [];
  assert.deepEqual(segs.map((s) => s.text), ["◎ 30% out in ~3h", "◆ 5%", "✻ 66%"]);
  assert.deepEqual(segs.map((s) => s.tone), ["warn", "warn", undefined]);
  assert.deepEqual(segs[0]?.meter, { value: 70, max: 100 });
  assert.equal(segs[0].title, "◎ Codex · ChatGPT · dev@example.com\nweek · 30% left · resets in 2d 2h\nout in ~3h · 10%/h");
  assert.equal(statusRich(m, NOW, NARROW).segments?.length, 1);
});

test("the tooltip: the summary, then a section per account with a row per window and the rate, failures and hosts after", () => {
  const t = statusRich(m, NOW, NORMAL).tooltip ?? [];
  assert.equal(t[0]?.heading, "4 accounts on 3 hosts · 1 low · 1 runs out before its reset");
  assert.equal(t[0].note, "1 host not read");
  assert.deepEqual(t.map((s) => s.heading), [
    t[0].heading, "◎ Codex · ChatGPT · dev@example.com", "◆ agy · Antigravity · g@example.com", "✻ Claude · alice@example.com",
    "✻ Claude · carol@example.com", "Not read",
  ]);
  assert.deepEqual(t[1]?.rows, [
    { label: "week", value: "30% left · resets in 2d 2h", meter: { value: 70, max: 100 } },
    { label: "rate", value: "out in ~3h · 10%/h", tone: "warn" },
  ]);
  assert.equal(t[4]?.note, "! access token expired");
  assert.deepEqual(t[5]?.rows, [{ label: "winbox", value: "unreachable: timed out", tone: "warn" }]);
});

test("within BeagleTerm's bounds: what does not fit is counted in a last note", () => {
  const many: UsageModel = { ...m, hostErrors: [], accounts: Array.from({ length: 20 }, (_, i) => acct("claude", `u${String(i)}@example.com`, 50 + i)) };
  const r = statusRich(many, NOW, WIDE);
  assert.ok((r.segments?.length ?? 0) <= MAX_SEGMENTS);
  const t = r.tooltip ?? [];
  assert.ok(t.length <= MAX_SECTIONS, String(t.length));
  assert.ok(t.reduce((n, s) => n + (s.rows?.length ?? 0), 0) <= MAX_ROWS);
  assert.match(t.at(-1)?.note ?? "", /^\+14 more · click for the full table$/);
});

test("short and long are the narrow and wide lines; a long one past 160 characters is left out", () => {
  const r = statusRich(m, NOW, NORMAL);
  assert.equal(r.short, "◎▰▰▰▰▱ 30% out in ~3h");
  assert.equal(r.long, "◎ ▰▰▰▰▱ 30% out in ~3h │ ◆ ▰▰▰▰▰ 5% │ ✻ ▰▰▱▱▱ 66% ⚠1");
  const many: UsageModel = { ...m, accounts: Array.from({ length: 12 }, (_, i) => acct("claude", `u${String(i)}@example.com`, 50)) };
  assert.equal(statusRich(many, NOW, NORMAL).long, undefined);
});

test("an account's tone: bad when used up or out within the hour, warn when low or out before its reset", () => {
  assert.equal(accountTone(acct("claude", "a", 0), NOW), "bad");
  assert.equal(accountTone(acct("claude", "a", 40, { burn: out(0.5) }), NOW), "bad");
  assert.equal(accountTone(acct("claude", "a", 40, { burn: out(3) }), NOW), "warn");
  assert.equal(accountTone(acct("claude", "a", 8), NOW), "warn");
  assert.equal(accountTone(acct("claude", "a", 40), NOW), undefined);
});

test("a refilling account's rate row says refilling, never a negative rate", () => {
  const refill: UsageModel = { ...m, hostErrors: [], accounts: [acct("agy", "g@example.com", 98, { burn: { pctPerHour: -1.2, spanMs: H, verdict: "ok" } })] };
  const r = statusRich(refill, NOW, WIDE);
  assert.deepEqual(r.tooltip?.[1]?.rows?.at(-1), { label: "rate", value: "refilling" });
  assert.doesNotMatch(JSON.stringify(r), /-1\.2|%\/h/);
});
