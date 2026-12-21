import assert from "node:assert/strict";
import { test } from "node:test";
import { NARROW, NORMAL, parseStatusWidth, WIDE, worseTone } from "../lib/status.ts";
import type { Burn } from "./burn.ts";
import type { AccountView, UsageModel } from "./model.ts";
import { burnTone, etaDetail, ICON, statusText, textWidth, usageBar, worstFirst } from "./status-line.ts";

const H = 3_600_000;
const NOW = 1_800_000_000_000;
const out = (hours: number): Burn => ({ pctPerHour: 10, spanMs: H, verdict: "out", outAt: NOW + hours * H });
const ok: Burn = { pctPerHour: 1, spanMs: H, verdict: "ok" };

function acct(tool: AccountView["tool"], label: string, leftPct: number, burn?: Burn): AccountView {
  return { tool, id: `${tool}:${label}`, label, where: "wsl", windows: [{ name: "week", usedPct: 100 - leftPct }], hosts: ["hub"], leftPct, binding: { name: "week", usedPct: 100 - leftPct }, ...(burn === undefined ? {} : { burn }) };
}

function model(accounts: AccountView[], hostErrors: { host: string; error: string }[] = []): UsageModel {
  return { at: NOW, accounts, hostErrors, hostsProbed: 1, hosts: [{ host: "hub" }] };
}

const m = model([
  acct("claude", "alice@example.com", 66, ok),
  acct("claude", "team@example.com", 30, out(3)),
  acct("codex", "dev@example.com", 86),
  acct("agy", "g@example.com", 99),
  acct("opencode", "go", 42),
]);

test("the bar is the share used, in five cells", () => {
  assert.equal(usageBar(100), "▱▱▱▱▱");
  assert.equal(usageBar(66), "▰▰▱▱▱");
  assert.equal(usageBar(30), "▰▰▰▰▱");
  assert.equal(usageBar(0), "▰▰▰▰▰");
});

test("worst first: used up, then soonest out before reset, then least left", () => {
  const order = worstFirst([acct("codex", "c", 50), acct("claude", "x", 0), acct("agy", "late", 80, out(9)), acct("agy", "soon", 70, out(2))]);
  assert.deepEqual(order.map((a) => a.label), ["x", "soon", "late", "c"]);
});

test("narrow: the worst account's icon, bar, what is left and its ETA", () => {
  assert.equal(statusText(m, NOW, NARROW), `${ICON.claude}▰▰▰▰▱ 30% out in ~3h`);
  assert.equal(statusText(model([acct("codex", "c", 86)]), NOW, NARROW), "◎▰▱▱▱▱ 86%", "no rate, no ETA");
});

test("normal: worst first, as many as fit in 80 with the time added, then +N", () => {
  const line = statusText(m, NOW, NORMAL);
  assert.ok(textWidth(line) <= NORMAL - 10, line);
  assert.match(line, /^✻ team ▰▰▰▰▱ 30% out in ~3h │ ◇ ▰▰▰▱▱ 42% │ /);
  assert.doesNotMatch(line, /ok to reset/, "only wide spends room on ok");
  assert.match(line, / \+\d$/);
});

test("wide: every account, ok to reset where the rate says so, hosts not read flagged", () => {
  const line = statusText(model(m.accounts.slice(), [{ host: "winbox", error: "unreachable" }]), NOW, WIDE);
  assert.equal(line.split(" │ ").length, 5);
  assert.match(line, /✻ alice ▰▰▱▱▱ 66% ok to reset/);
  assert.match(line, / ⚠1$/);
});

test("a number of characters fits that many", () => {
  for (const w of [30, 50, 120]) {
    const line = statusText(m, NOW, w);
    // The worst account always shows; a second one only when it fits.
    assert.ok(textWidth(line) <= w - 10 || !line.includes(" │ "), `${String(w)}: ${line}`);
  }
  assert.equal(statusText(m, NOW, 200).includes("+"), false, "everything fits in 200");
});

test("nothing readable: says so", () => {
  assert.equal(statusText(model([]), NOW, NORMAL), "no accounts read");
  assert.equal(statusText(model([], [{ host: "a", error: "x" }]), NOW, NARROW), "⚠ 1 hosts not read");
});

test("tone follows the worst ETA: bad within the hour, warn before the reset, nothing otherwise", () => {
  assert.equal(burnTone(m, NOW), "warn");
  assert.equal(burnTone(model([acct("claude", "a", 5, out(0.5))]), NOW), "bad");
  assert.equal(burnTone(model([acct("claude", "a", 50, ok), acct("codex", "b", 10)]), NOW), undefined);
  assert.equal(worseTone("ok", "warn"), "warn");
  assert.equal(worseTone("bad", "warn"), "bad");
  assert.equal(worseTone("warn", undefined), "warn");
});

test("the tooltip names what runs out, with its rate", () => {
  assert.deepEqual(etaDetail(m, NOW), ["runs out: claude team@example.com in ~3h (10%/h)"]);
});

test("--status-width: presets and a number, nothing else", () => {
  assert.equal(parseStatusWidth("narrow"), NARROW);
  assert.equal(parseStatusWidth("normal"), 80);
  assert.equal(parseStatusWidth("wide"), WIDE);
  assert.equal(parseStatusWidth("120"), 120);
  for (const bad of ["", "10", "x", "1.5"]) assert.ok(parseStatusWidth(bad) instanceof Error, bad);
});
