import assert from "node:assert/strict";
import { test } from "node:test";
import { parseMachines } from "./machines.ts";

test("a machine whose WSL is switched off is not one to ask; other kinds and comments change nothing", () => {
  const rows = parseMachines("# list\none one\ntwo 192.0.2.2 linux\nthree three nowsl\nfour four # nowsl\n");
  assert.deepEqual(rows, [{ label: "one", target: "one" }, { label: "two", target: "192.0.2.2" }, { label: "four", target: "four" }]);
});
