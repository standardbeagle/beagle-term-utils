import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildModel, type UsageModel } from "./model.ts";
import { MAX_NAMES, namesFile, readNames, recordNames } from "./names.ts";

const NOW = 1_800_000_000_000;
const signedIn = (...accounts: readonly (readonly [string, string, string])[]): UsageModel =>
  buildModel([{ host: "h", result: { machineId: "m", hostname: "h", accounts: accounts.map(([tool, id, label]) =>
    ({ tool: tool as "claude" | "codex", id, label, where: "wsl", windows: [{ name: "week", usedPct: 5 }] })) } }], NOW);
const fresh = (): string => join(mkdtempSync(join(tmpdir(), "names-")), "sub", "n.json");

test("the names live beside the readings", () => {
  assert.equal(namesFile({ XDG_STATE_HOME: "/s" }), "/s/fleet-views/ai-usage-names.json");
});

test("an account signed out of keeps its name; only Claude accounts are recorded", () => {
  const file = fresh();
  recordNames(signedIn(["claude", "c1", "alice"], ["claude", "c2", "bob"], ["codex", "x1", "carol"]), [], file);
  const all = recordNames(signedIn(["claude", "c2", "bob"]), [], file);
  assert.deepEqual([...all].sort(), [["c1", "alice"], ["c2", "bob"]]);
  assert.deepEqual(readNames(file), all);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("a changed name replaces the old one, and past the cap the oldest accounts not signed in go", () => {
  const file = fresh();
  recordNames(signedIn(["claude", "c0", "bob"]), [], file);
  assert.deepEqual([...recordNames(signedIn(["claude", "c0", "bert"]), [], file)], [["c0", "bert"]]);
  recordNames(signedIn(...Array.from({ length: MAX_NAMES - 1 }, (_, i) => ["claude", `c${String(i + 1)}`, `n${String(i + 1)}`] as const)), [], file);
  assert.equal(readNames(file).get("c0"), "bert");
  const all = recordNames(signedIn(["claude", "new", "dave"]), [], file);
  assert.equal(all.size, MAX_NAMES);
  assert.equal(all.has("c0"), false);
  assert.deepEqual(readNames(file), all);
});

test("a record that cannot be read is not written over; one that is not names is replaced", () => {
  const dir = fresh();
  mkdirSync(dir, { recursive: true });
  assert.deepEqual([...recordNames(signedIn(["claude", "c1", "alice"]), [], dir)], [["c1", "alice"]]);
  assert.ok(statSync(dir).isDirectory());
  assert.equal(readNames(dir).size, 0);
  const file = fresh();
  recordNames(signedIn(["claude", "c1", "alice"]), [], file);
  writeFileSync(file, "[1]");
  recordNames(signedIn(["claude", "c1", "alice"]), [], file);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { c1: "alice" });
});

test("the cap never drops an account that is always listed", () => {
  const file = fresh();
  recordNames(signedIn(["claude", "claude:c0", "alice@x"], ["claude", "claude:c1", "bob@x"]), [], file);
  const many = signedIn(...Array.from({ length: MAX_NAMES - 1 }, (_, i) => ["claude", `n${String(i)}`, `n${String(i)}`] as const));
  const all = recordNames(many, ["alice@"], file);
  assert.equal(all.size, MAX_NAMES);
  assert.equal(all.get("claude:c0"), "alice@x");
  assert.equal(all.get("claude:c1"), undefined);
});
