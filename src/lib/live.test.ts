import assert from "node:assert/strict";
import { test } from "node:test";
import { Script } from "node:vm";
import { useFormats } from "./formats.ts";
import { ageText, changeKey, heartbeatMs, liveUntil, shouldPost, staleAfterMs, statusLine } from "./live.ts";
import { pageHtml, pageScript } from "./page.ts";

useFormats({ locale: "en-GB", timeZone: "UTC" });
const NOW = 1_797_570_000_000;
const base = { postedKey: "a", postedAt: NOW - 60_000, key: "a", now: NOW, intervalS: 15, asked: false, showingRefreshing: false };

test("the panel is re-sent only when it changed, was asked for, says refreshing, or is due a heartbeat", () => {
  assert.equal(shouldPost(base), false, "unchanged, recent");
  assert.equal(shouldPost({ ...base, postedKey: undefined, postedAt: undefined }), true, "first post");
  assert.equal(shouldPost({ ...base, key: "b" }), true, "changed");
  assert.equal(shouldPost({ ...base, asked: true }), true, "the user pressed refresh");
  assert.equal(shouldPost({ ...base, showingRefreshing: true }), true, "clear the refreshing mark");
  assert.equal(shouldPost({ ...base, postedAt: NOW - heartbeatMs(15) }), true, "heartbeat");
});

test("heartbeats come at least every 5 minutes, and the page outlives one heartbeat and one collection", () => {
  assert.equal(heartbeatMs(15), 300_000);
  assert.equal(heartbeatMs(300), 600_000);
  assert.ok(liveUntil(NOW, 300) > NOW + heartbeatMs(300) + 300_000);
});

test("the change key ignores the collection time, nothing else", () => {
  assert.equal(changeKey({ at: 1, owners: [{ at: 5, n: 1 }] }), changeKey({ at: 2, owners: [{ at: 6, n: 1 }] }));
  assert.notEqual(changeKey({ at: 1, n: 1 }), changeKey({ at: 1, n: 2 }));
});

test("the status line is one line that fits the terminal", () => {
  const line = statusLine({
    name: "fleet-queue", brief: "3 stalled", checkedAt: NOW, nextAt: NOW + 15_000, refreshing: false, now: NOW, columns: 200,
  });
  assert.match(line, /^fleet-queue · 3 stalled · updated \d\d:\d\d · next in 15s · r refresh · q quit$/);
  assert.match(statusLine({ name: "x", brief: "", checkedAt: undefined, nextAt: undefined, refreshing: true, now: NOW, columns: 200 }),
    /^x · refreshing… · r refresh/);
  const narrow = statusLine({ name: "fleet-queue", brief: "3 stalled", checkedAt: NOW, nextAt: NOW, refreshing: false, now: NOW, columns: 20 });
  assert.equal(narrow.length, 20);
  assert.ok(!narrow.includes("\n"));
});

test("the page is fixed per view and its script parses", () => {
  assert.equal(pageHtml("Fleet queue"), pageHtml("Fleet queue"));
  assert.ok(pageHtml("<x>").includes("&#60;x&#62;"));
  assert.doesNotThrow(() => new Script(pageScript)); // compiles only: it runs in the frame
});

test("the pinned line says how live it is, and markdown in names shows literally", async () => {
  const { mdText, pinLine } = await import("./pin.ts");
  const live = { mode: "watch" as const, checkedAt: NOW, changedAt: NOW };
  assert.match(pinLine("x", live, NOW), /^x · \d\d:\d\d \S+$/);
  assert.match(pinLine("x", { ...live, refreshing: true }, NOW), /^↻ x · /);
  assert.match(pinLine("x", { ...live, mode: "stopped", stoppedAt: NOW }, NOW), /^■ stopped \d\d:\d\d \S+ · x$/);
  assert.match(pinLine("x", { ...live, mode: "snapshot" }, NOW), /^x · snapshot \d\d:\d\d \S+$/);
  assert.equal(mdText("a_b*[c]"), "a\\_b\\*\\[c\\]");
});

test("data is stale after two intervals and never before ten minutes, and says how old in a few letters", () => {
  assert.equal(staleAfterMs(60), 10 * 60_000, "a one-minute watcher is not stale after two missed minutes");
  assert.equal(staleAfterMs(600), 20 * 60_000);
  assert.equal(ageText(12 * 60_000), "12m");
  assert.equal(ageText(3 * 3_600_000), "3h");
  assert.equal(ageText(3 * 86_400_000), "3d");
});
