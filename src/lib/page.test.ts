import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";

// The panel's script runs in the window, so its zone and language are the window's. Here node stands in for the
// window: a child per zone, with only as much document as one tick touches.
const CHILD = `
const { pageScript } = await import(${JSON.stringify(join(import.meta.dirname, "page.ts"))});
const vm = await import("node:vm");
const at = Number(process.env.AT);
const el = (dataset) => ({ dataset, title: "", textContent: "", innerHTML: "", hidden: false, style: {},
  classList: { toggle() {}, add() {}, remove() {}, contains: () => false }, querySelectorAll: () => [], querySelector: () => null,
  addEventListener() {}, setAttribute() {}, removeAttribute() {}, append() {}, replaceChildren() {} });
const local = el({ local: String(at) }), next = el({ in: String(at) }), ago = el({ ago: String(at) });
const any = new Map();
const document = { ...el({}), body: el({}), documentElement: el({}), activeElement: null, createElement: () => el({}),
  getElementById: (id) => { if (!any.has(id)) any.set(id, el({})); return any.get(id); },
  querySelectorAll: (q) => q === "[data-local]" ? [local] : q === "[data-in]" ? [next] : q === "[data-ago]" ? [ago] : [] };
class Now extends Date { constructor(...a) { a.length ? super(...a) : super(at - 3600e3); } static now() { return at - 3600e3; } }
const ticks = [];
const window = { beagle: { onData() {}, send() {}, post() {} }, addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) };
const run = (f) => { ticks.push(f); return 0; };
vm.runInNewContext(pageScript, { window, document, Date: Now, Intl, setInterval: run, setTimeout: run, addEventListener() {}, console, requestAnimationFrame: run });
for (const f of ticks) f();
console.log(JSON.stringify([local.textContent, local.title, next.textContent, next.title, ago.title].map((s) => s.replaceAll("\\u202f", " "))));
`;

function inWindow(env: Record<string, string>): string[] {
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", CHILD], {
    encoding: "utf8", env: { PATH: process.env["PATH"] ?? "", AT: String(Date.parse("2026-12-21T19:00:00Z")), ...env },
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout) as string[];
}

test("the panel says times in the window's zone and clock, with the full date and zone on hover", () => {
  assert.deepEqual(inWindow({ TZ: "America/Chicago", LC_ALL: "en_US.UTF-8" }),
    ["Mon 1:00 PM", "Mon, Dec 21, 2026, 1:00 PM CST", "in 1h", "Mon, Dec 21, 2026, 1:00 PM CST", "Mon, Dec 21, 2026, 1:00 PM CST"]);
  const [local, title] = inWindow({ TZ: "Asia/Kolkata", LC_ALL: "en_GB.UTF-8" });
  assert.equal(local, "Tue 00:30");
  assert.match(title ?? "", /22 Dec 2026.* 00:30 (GMT\+5:30|IST)$/);
});
