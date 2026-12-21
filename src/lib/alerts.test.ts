import assert from "node:assert/strict";
import { test } from "node:test";
import { type Alert, type AlertBook, applyOp, noticeKey, parseBook, planAlerts } from "./alerts.ts";

const a = (key: string, sig = "on"): Alert => ({ key, sig, title: `t ${key}`, summary: "s", severity: "warning" });

function step(book: AlertBook, active: Alert[], unsure: (k: string) => boolean = () => false): [AlertBook, string[]] {
  const ops = planAlerts(book, active, (k) => (k.startsWith("r") ? a(k, "reset") : undefined), unsure);
  let next = book;
  for (const op of ops) next = applyOp(next, op, 1, op.op === "raise" ? `n-${op.alert.key}` : undefined, true);
  return [next, ops.map((o) => (o.op === "raise" ? `raise ${o.alert.key}` : `${o.followUp ? "follow" : "clear"} ${o.key}`))];
}

test("a condition is raised once, again only when it changes, and cleared when it stops", () => {
  let book: AlertBook = {};
  let ops: string[];
  [book, ops] = step(book, [a("x")]);
  assert.deepEqual(ops, ["raise x"]);
  assert.equal(book["x"]?.noticeId, "n-x");
  [book, ops] = step(book, [a("x")]);
  assert.deepEqual(ops, [], "no repeat on every refresh");
  [book, ops] = step(book, [a("x", "worse")]);
  assert.deepEqual(ops, ["raise x"], "a change is raised again");
  [book, ops] = step(book, []);
  assert.deepEqual(ops, ["clear x"]);
  assert.deepEqual(book, {});
  [, ops] = step(book, [a("x")]);
  assert.deepEqual(ops, ["raise x"], "it recurs");
});

test("a cleared condition can be replaced by a follow-up; one this refresh could not judge is kept", () => {
  const [book1] = step({}, [a("r1"), a("y")]);
  const [book, ops] = step(book1, [], (k) => k === "y");
  assert.deepEqual(ops, ["follow r1"]);
  assert.deepEqual(Object.keys(book), ["y"]);
});

test("a failed raise is tried again; the book reads back from its file", () => {
  const op = planAlerts({}, [a("x")])[0];
  assert.ok(op);
  assert.deepEqual(applyOp({}, op, 1, undefined, false), {});
  assert.deepEqual(parseBook(JSON.parse('{"x":{"sig":"on","title":"t","at":5,"noticeId":"n"},"bad":{"sig":1}}')),
    { x: { sig: "on", title: "t", at: 5, noticeId: "n" } });
  assert.deepEqual(parseBook("nope"), {});
  assert.equal(noticeKey("ai-usage", "low:claude:a b/c"), "ai-usage.low:claude:a_b_c");
});
