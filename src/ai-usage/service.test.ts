import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { findBeaglectl } from "../lib/beaglectl.ts";
import { addonIn, keeperWords, decide, lastRunFailed, leftovers, serverView, startArgs, timerUnits } from "./service.ts";

const view = (running: string[], owner?: string, daemon = "d1") => ({ daemonInstanceId: daemon, running: new Set(running), itemOwnerOp: owner, itemOwnerOps: owner === undefined ? [] : [owner] });

test("the watcher it started and that still runs on the same server is left alone", () => {
  assert.deepEqual(decide({ operationId: "op-a", daemonInstanceId: "d1" }, view(["op-a"], "op-a")), { kind: "running", op: { operationId: "op-a", daemonInstanceId: "d1" } });
});

test("a restarted server no longer lists the old one's id: started again", () => {
  assert.deepEqual(decide({ operationId: "op-a", daemonInstanceId: "d0" }, view([], undefined, "d1")), { kind: "start" });
});

test("a live upgrade is a new server that took the watcher over: kept, though its item is not up again yet", () => {
  assert.deepEqual(decide({ operationId: "op-a", daemonInstanceId: "d0" }, view(["op-a"], undefined, "d1")),
    { kind: "running", op: { operationId: "op-a", daemonInstanceId: "d1" } });
});

test("a watcher started by hand, owning the item, is adopted instead of doubled", () => {
  assert.deepEqual(decide(undefined, view(["op-h"], "op-h")), { kind: "adopt", op: { operationId: "op-h", daemonInstanceId: "d1" } });
  assert.deepEqual(decide({ operationId: "op-gone", daemonInstanceId: "d1" }, view(["op-h"], "op-h")).kind, "adopt");
});

test("nothing running and no item: start one; an item whose owner ended does not count", () => {
  assert.deepEqual(decide(undefined, view([])), { kind: "start" });
  assert.deepEqual(decide(undefined, view([], "op-dead")), { kind: "start" });
});

test("once the add-on runs, the timer's watcher and one started by hand end; the add-on's own never does", () => {
  const kept = { operationId: "op-timer", daemonInstanceId: "d1" };
  assert.deepEqual(leftovers(kept, view(["op-timer", "op-hand", "op-new"], "op-hand"), "new"), ["op-timer", "op-hand"]);
  assert.deepEqual(leftovers(kept, view(["op-timer"], "op-timer"), "new"), ["op-timer"], "once each");
  assert.deepEqual(leftovers(kept, view(["op-new"], "op-new"), "new"), [], "installed again: nothing left to end");
  assert.deepEqual(leftovers({ ...kept, daemonInstanceId: "d0" }, view(["op-timer"]), "new"), ["op-timer"], "one a live upgrade took over");
  assert.deepEqual(leftovers({ ...kept, daemonInstanceId: "d0" }, view([]), "new"), [], "one a restart ended");
  const two = { ...view(["op-timer", "op-old"]), itemOwnerOps: ["op-timer", "op-old"] };
  assert.deepEqual(leftovers(kept, two, "new"), ["op-timer", "op-old"], "every one with an item up");
});

test("the add-on is read by its name, with whether it is on and what it runs as", () => {
  const list = { addons: [{ name: "other", enabled: true, processId: "x" }, { name: "ai-usage", enabled: true, processId: "p1" }] };
  assert.deepEqual(addonIn(list), { on: true, processId: "p1" });
  assert.equal(addonIn({ addons: [{ name: "ai-usage", enabled: false }] })?.on, false);
  assert.equal(addonIn({ addons: [] }), undefined);
});

test("bctl's op list and status list read into a server view", () => {
  const v = serverView(
    { daemonInstanceId: "d1", operations: [
      { operationId: "op-a", state: "running", done: false },
      { operationId: "op-b", state: "exited", done: true },
    ] },
    { items: [{ key: "ai-usage", ownerProcessId: "a" }, { key: "other", ownerProcessId: "x" }] },
  );
  if (v === undefined) throw new Error("no view");
  assert.equal(v.daemonInstanceId, "d1");
  assert.deepEqual([...v.running], ["op-a"]);
  assert.equal(v.itemOwnerOp, "op-a");
  assert.equal(serverView(undefined, undefined), undefined, "no server: nothing is decided");
  assert.equal(serverView({ daemonInstanceId: "d1", operations: [] }, [])?.itemOwnerOp, undefined);
});

test("the timer carries the instance name only, never a token, and runs ensure every minute", () => {
  const u = timerUnits("/home/me/.local/bin/ai-usage", "dev");
  assert.match(u.service, /^ExecStart=\/home\/me\/\.local\/bin\/ai-usage service ensure$/m);
  assert.match(u.service, /^Environment=BEAGLETERM_INSTANCE=dev$/m);
  assert.doesNotMatch(u.service, /TOKEN|SOCKET/);
  assert.match(u.timer, /^OnUnitActiveSec=1min$/m);
  assert.doesNotMatch(timerUnits("/x", undefined).service, /Environment=/);
});

test("the watcher is started as a service that is not re-run, where this bctl knows those flags", () => {
  const now = "bctl op start [--host <uri>] [--once] [--service] [--tag <t>]... -- <cmd> [args]";
  assert.deepEqual(startArgs(now, "/home/me/.local/bin/ai-usage"),
    ["op", "start", "--name", "ai-usage-status", "--service", "--once", "--tag", "ai-usage-status", "--", "/home/me/.local/bin/ai-usage", "--status"]);
  assert.deepEqual(startArgs("bctl op start [--host <uri>] [--tag <t>]... -- <cmd>", "ai-usage"),
    ["op", "start", "--name", "ai-usage-status", "--tag", "ai-usage-status", "--", "ai-usage", "--status"], "an older bctl: as before");
});

test("beaglectl is found without a terminal's PATH: in the session server's own directory, of the right instance", () => {
  const home = mkdtempSync(join(tmpdir(), "btu-ctl-"));
  try {
    for (const d of [".beagle-term", ".beagle-term-work", "bin"]) {
      mkdirSync(join(home, d));
      writeFileSync(join(home, d, "beaglectl"), "");
      chmodSync(join(home, d, "beaglectl"), 0o755);
    }
    const timer = { PATH: join(home, "nothing") };
    assert.equal(findBeaglectl(timer, home), join(home, ".beagle-term", "beaglectl"));
    assert.equal(findBeaglectl({ ...timer, BEAGLETERM_INSTANCE: "default" }, home), join(home, ".beagle-term", "beaglectl"));
    assert.equal(findBeaglectl({ ...timer, BEAGLETERM_INSTANCE: "work" }, home), join(home, ".beagle-term-work", "beaglectl"));
    assert.equal(findBeaglectl({ PATH: join(home, "bin") }, home), "beaglectl", "a terminal's own comes first");
    assert.equal(findBeaglectl({ ...timer, FLEET_VIEWS_BEAGLECTL: "/x" }, home), "/x");
    assert.equal(findBeaglectl(timer, join(home, "nobody")), "beaglectl", "nowhere: the plain name, so the error names it");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a timer whose last run failed keeps nothing; one that has not run yet has not failed", () => {
  assert.equal(lastRunFailed("Result=exit-code\n"), true);
  assert.equal(lastRunFailed("Result=success\n"), false);
  assert.equal(lastRunFailed(""), false);
});

test("check names the add-on only where it is registered and on, else the timer, and a failed timer as nothing", () => {
  assert.match(keeperWords({ on: true }, false, false), /add-on/);
  for (const addon of [undefined, addonIn({ addons: [] }), { on: false }]) {
    assert.match(keeperWords(addon, true, false), /^the systemd user timer/);
    assert.match(keeperWords(addon, true, true), /^nothing: the last run/);
    assert.match(keeperWords(addon, false, false), /^nothing \(ai-usage service install\)/);
  }
});

/** `ai-usage service restart` end to end, against a beaglectl and a systemctl that keep their operations as files. Each
 * running watcher has an item up; `addon` is the process the add-on runs as. */
function restarted(opts: { running: string[]; kept?: string; addon?: string; timer?: boolean; stuck?: boolean }): { code: number | null; out: string; running: string[]; calls: string[] } {
  const home = mkdtempSync(join(tmpdir(), "btu-restart-"));
  try {
    const at = (...p: string[]): string => join(home, ...p);
    const script = (name: string, body: string): void => {
      writeFileSync(at("bin", name), `#!/usr/bin/env bash\ncd "${home}"\necho "${name} $*" >> calls\n${body}\n`);
      chmodSync(at("bin", name), 0o755);
    };
    for (const d of ["bin", "ops"]) mkdirSync(at(d));
    for (const id of opts.running) writeFileSync(at("ops", id), "");
    if (opts.addon !== undefined) writeFileSync(at("addon"), opts.addon);
    script("beaglectl", `list() { sep=; for f in ops/*; do [ -e "$f" ] || continue; id=\${f#ops/}; printf "$sep$1" "\${id#op-}"; sep=,; done; }
case "$1 $2" in
  "op list") echo "{\\"daemonInstanceId\\":\\"d1\\",\\"operations\\":[$(list '{"operationId":"op-%s","state":"running"}')]}" ;;
  "status list") echo "{\\"items\\":[$(list '{"key":"ai-usage","ownerProcessId":"%s"}')]}" ;;
  "op cancel") ${opts.stuck === true ? ":" : "rm \"ops/$3\""} ;;
  "op wait") [ ! -e "ops/$3" ] || exit 124; exit 130 ;;
  "op start") touch ops/op-new; echo '{"operationId":"op-new"}' ;;
  "addon list") [ -f addon ] || exit 2; echo "{\\"addons\\":[{\\"name\\":\\"ai-usage\\",\\"enabled\\":true,\\"processId\\":\\"$(cat addon)\\"}]}" ;;
  "addon restart") rm -f "ops/op-$(cat addon)"; touch ops/op-new ;;
esac`);
    // The timer's unit runs ensure, which starts one where none runs.
    script("systemctl", "[ -n \"$(ls ops)\" ] || touch ops/op-new");
    if (opts.timer === true) {
      mkdirSync(at("config", "systemd", "user"), { recursive: true });
      writeFileSync(at("config", "systemd", "user", "ai-usage-status.timer"), "");
    }
    if (opts.kept !== undefined) {
      mkdirSync(at(".local", "state", "beagle-term-utils"), { recursive: true });
      writeFileSync(at(".local", "state", "beagle-term-utils", "ai-usage-status.json"), JSON.stringify({ operationId: opts.kept, daemonInstanceId: "d1" }));
    }
    const r = spawnSync(process.execPath, [join(import.meta.dirname, "main.ts"), "service", "restart"], {
      encoding: "utf8",
      env: { ...process.env, HOME: home, XDG_CONFIG_HOME: at("config"), PATH: `${at("bin")}:${process.env["PATH"] ?? ""}`, FLEET_VIEWS_BEAGLECTL: at("bin", "beaglectl") },
    });
    const calls = existsSync(at("calls")) ? readFileSync(at("calls"), "utf8").trim().split("\n") : [];
    return { code: r.status, out: r.stdout + r.stderr, running: readdirSync(at("ops")), calls: calls.filter((c) => /cancel|start/.test(c)) };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test("restart replaces the watcher through what keeps it: the add-on, the timer, or an operation started by hand", () => {
  const addon = restarted({ running: ["op-a"], addon: "a" });
  assert.deepEqual([addon.code, addon.running, addon.calls], [0, ["op-new"], ["beaglectl addon restart ai-usage"]], addon.out);
  const both = restarted({ running: ["op-a", "op-hand"], addon: "a" });
  assert.deepEqual([both.code, both.running, both.calls], [0, ["op-new"], ["beaglectl op cancel op-hand", "beaglectl addon restart ai-usage"]], both.out);
  const timer = restarted({ running: ["op-t"], kept: "op-t", timer: true });
  assert.deepEqual([timer.code, timer.running, timer.calls], [0, ["op-new"], ["beaglectl op cancel op-t", "systemctl --user start ai-usage-status.service"]], timer.out);
  const hand = restarted({ running: ["op-hand"] });
  assert.deepEqual([hand.code, hand.running, hand.calls[0]], [0, ["op-new"], "beaglectl op cancel op-hand"], hand.out);
  assert.match(hand.calls[1] ?? "", /^beaglectl op start .*ai-usage --status$/);
});

test("restart starts nothing where no watcher runs, and no second one beside a watcher that does not end", () => {
  for (const opts of [{}, { timer: true, kept: "op-gone" }, { addon: "gone" }]) {
    const none = restarted({ running: [], ...opts });
    assert.deepEqual([none.code, none.running, none.calls], [0, [], []], none.out);
  }
  const stuck = restarted({ running: ["op-t"], kept: "op-t", timer: true, stuck: true });
  assert.deepEqual([stuck.code, stuck.running, stuck.calls], [1, ["op-t"], ["beaglectl op cancel op-t"]], stuck.out);
});

const hasStatewalk = spawnSync("statewalk", ["--version"]).status === 0;

test("the keeper's model holds, and without the restart a deploy leaves old code running", { skip: !hasStatewalk && "needs statewalk" }, () => {
  const out = mkdtempSync(join(tmpdir(), "statewalk-"));
  const check = (model: string): { status: number | null; stdout: string } =>
    spawnSync("statewalk", ["check", join(import.meta.dirname, "..", "..", "models", model), "--out", out], { encoding: "utf8", timeout: 120_000 });
  try {
    const kept = check("status-keeper.kdl");
    assert.equal(kept.status, 0, kept.stdout);
    const left = check("unprotected/status-keeper-deploy.kdl");
    assert.notEqual(left.status, 0);
    assert.match(left.stdout, /VIOLATION invariant on-the-installed-code /);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
