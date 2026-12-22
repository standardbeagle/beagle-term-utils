import assert from "node:assert/strict";
import { test } from "node:test";
import { capabilitiesSayRich, plainLine, statusHelpSupportsSet, statusSetArgs, toneOf } from "./status.ts";
import { staleItem, statusItem, type ViewSpec } from "./view.ts";
import { html } from "./html.ts";

test("status set is there only when status --help names it, not when the old terminal-status verb answers", () => {
  assert.equal(statusHelpSupportsSet(0, "usage: beaglectl status set <key> <text> [--title t]"), true);
  assert.equal(statusHelpSupportsSet(0, "beaglectl status                  Terminal status (cwd, git, running state)"), false);
  assert.equal(statusHelpSupportsSet(1, "beaglectl: unknown command \"status\""), false);
  assert.equal(statusHelpSupportsSet(null, "spawn beaglectl ENOENT"), false);
  assert.equal(statusHelpSupportsSet(2, "beaglectl status set <key> <text>"), false, "a failing help is not trusted");
});

test("the status line is the pinned markdown as plain text on one line", () => {
  assert.equal(plainLine("**fleet** 3 running · stalled: lint\\_t1 on b\\*x"), "fleet 3 running · stalled: lint_t1 on b*x");
  assert.equal(plainLine("a\nb\r\n c"), "a b c");
});

test("status set carries title, tone and click only when given", () => {
  assert.deepEqual(statusSetArgs("k", { text: "t" }), ["status", "set", "k", "t"]);
  assert.deepEqual(statusSetArgs("k", { text: "t", title: "a\nb", tone: "warn", click: "fleet-queue" }),
    ["status", "set", "k", "t", "--title", "a\nb", "--tone", "warn", "--click", "fleet-queue"]);
});

test("tone comes from the alerts a view would raise, and unreadable data is at least warn", () => {
  assert.equal(toneOf([], false), "ok");
  assert.equal(toneOf([], true), "warn");
  assert.equal(toneOf(["info"], false), "ok");
  assert.equal(toneOf(["warning"], false), "warn");
  assert.equal(toneOf(["warning", "error"], false), "bad");
});

interface M { readonly left: number; readonly broken: boolean }
const spec: ViewSpec<M> = {
  name: "demo",
  title: "Demo",
  defaultIntervalS: 15,
  usage: "",
  collect: () => Promise.resolve({ left: 50, broken: false }),
  text: () => "",
  body: () => html``,
  sub: (m) => `${String(m.left)}% left`,
  brief: () => "",
  pin: () => "",
  statusDetail: (m) => [`**${String(m.left)}%** left`, "second line"],
  unreadable: (m) => m.broken,
  alerts: {
    defaultThreshold: 10,
    read: (m, _now, threshold) => ({
      active: m.left < threshold ? [{ key: "low", sig: "low", title: "low", summary: "", severity: m.left <= 0 ? "error" : "warning" }] : [],
      unsure: () => false,
      followUp: () => undefined,
    }),
  },
};

test("a view's status item: plain line, detail as tooltip ending in what a click does, tone by the alert threshold", () => {
  const item = statusItem(spec, { left: 50, broken: false }, "**demo** 50% · 11:20", 0, undefined);
  // The click opens the view and keeps it open (--open): a bare `demo` is a snapshot that collects from scratch and
  // exits, and its panel goes with it.
  assert.deepEqual(item, {
    text: "demo 50% · 11:20", title: "50% left\nsecond line\nclick: open demo", tone: "ok", click: "demo --open",
  });
  assert.equal(statusItem(spec, { left: 5, broken: false }, "", 0, undefined).tone, "warn");
  assert.equal(statusItem(spec, { left: 0, broken: false }, "", 0, undefined).tone, "bad");
  assert.equal(statusItem(spec, { left: 50, broken: false }, "", 0, 60).tone, "warn", "--alert moves the threshold");
  assert.equal(statusItem(spec, { left: 50, broken: true }, "", 0, undefined).tone, "warn");
});

test("rich parts go only to a BeagleTerm that advertises status.items.rich; an older one gets the plain item", () => {
  const item = { text: "line", title: "plain tooltip", tone: "ok" as const, rich: { segments: [{ text: "a", tone: "bad" as const }], tooltip: [{ heading: "h" }] } };
  assert.deepEqual(statusSetArgs("k", item), ["status", "set", "k", "line", "--title", "plain tooltip", "--tone", "ok"]);
  const args = statusSetArgs("k", item, true);
  assert.deepEqual(args.slice(0, 8), ["status", "set", "k", "line", "--title", "plain tooltip", "--tone", "ok"]);
  assert.equal(args[8], "--rich");
  assert.deepEqual(JSON.parse(args[9] ?? ""), item.rich);
  assert.deepEqual(statusSetArgs("k", { text: "line" }, true), ["status", "set", "k", "line"]);
});

test("capabilities say rich only when the feature is true", () => {
  assert.equal(capabilitiesSayRich(0, JSON.stringify({ features: { "status.items.rich": true } })), true);
  assert.equal(capabilitiesSayRich(0, JSON.stringify({ features: { "status.items.rich": false } })), false);
  assert.equal(capabilitiesSayRich(0, JSON.stringify({ features: {} })), false);
  assert.equal(capabilitiesSayRich(0, "not json"), false);
  assert.equal(capabilitiesSayRich(1, JSON.stringify({ features: { "status.items.rich": true } })), false);
});

test("a stale item says how old it is first, in words, with a warn dot at least and no rich parts", () => {
  const item = staleItem({ text: "✻ alice 86% used", title: "detail", tone: "ok", click: "demo --open", rich: { segments: [] } }, 0, 2 * 3_600_000);
  assert.equal(item.text, "⌛ 2h old · ✻ alice 86% used");
  assert.match(item.title ?? "", /^Not refreshed for 2h: the numbers below are that old/);
  assert.equal(item.tone, "warn");
  assert.equal(item.click, "demo --open");
  assert.equal(item.rich, undefined, "an older or a rich BeagleTerm shows the same marker");
  assert.equal(staleItem({ text: "x", tone: "bad" }, 0, 3_600_000).tone, "bad", "bad stays bad");
});
