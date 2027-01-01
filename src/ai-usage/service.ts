// `ai-usage service`: keep the --status watcher running, so the status-bar item never dies silently.
//
//   ai-usage service install   start the watcher now and keep it running from now on
//   ai-usage service check     is it running (exit 0) or not (exit 1); what keeps it
//   ai-usage service ensure    start it when it is not running (what the keeper runs every minute)
//   ai-usage service restart   replace a running watcher by one that runs the installed code (install.sh runs it)
//   ai-usage service remove    stop it and stop keeping it
//
// A status item belongs to the process that set it and goes when that process ends, so the watcher has to live under
// BeagleTerm's session server (an operation), and something has to start it again after the server restarts. Two
// keepers, the better one first:
//
//   1. a BeagleTerm add-on (`bctl addon`, a session server that starts its add-ons with itself): the server keeps it,
//      once, through restarts and live upgrades. Used whenever this BeagleTerm has add-ons.
//   2. until then, a systemd user timer that runs `ai-usage service ensure` every minute. ensure is idempotent: it
//      remembers the operation it started (and the server it started it on) and starts one only when that one is gone,
//      adopting a watcher started by hand (the operation that owns the ai-usage item) instead of doubling it.
//
// The rule for "start one or not" is decide() below, and models/status-keeper.kdl is its lifecycle.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { dirname, join } from "node:path";
import { BEAGLECTL } from "../lib/beaglectl.ts";
import { isRecord, parseJson, records, str } from "../lib/json.ts";
import { run } from "../lib/proc.ts";

export const SERVICE_USAGE = `ai-usage service — keep the status-bar item running

  ai-usage service install   start the --status watcher now, and keep it running after BeagleTerm restarts
  ai-usage service check     exit 0 when it runs, 1 when it does not or its keeper fails; says what keeps it
  ai-usage service ensure    start it if it is not running (the keeper runs this every minute)
  ai-usage service restart   replace the running watcher by one on the installed code; starts nothing where none runs
  ai-usage service remove    stop it and stop keeping it

It keeps it as a BeagleTerm add-on where BeagleTerm has add-ons (bctl addon), else with a systemd user timer.`;

/** The add-on's name, the one BeagleTerm itself offers it by: whoever adds it first, the other finds it there. */
export const ADDON = "ai-usage";
/** The timer's operation's name and tag, and the status item's key. */
export const WATCHER = "ai-usage-status";
export const ITEM_KEY = "ai-usage";
const UNIT = "ai-usage-status";

/** The operation ensure started, on which server. */
export interface KeptOp { readonly operationId: string; readonly daemonInstanceId: string }

/** What the server says: its instance, its operations' states, and who owns the ai-usage item. */
export interface ServerView {
  readonly daemonInstanceId: string;
  readonly running: ReadonlySet<string>;
  readonly itemOwnerOp: string | undefined;
  /** Every watcher that has an ai-usage item up: more than one when something started a second. */
  readonly itemOwnerOps: readonly string[];
}

export type Decision =
  | { readonly kind: "running"; readonly op: KeptOp }
  | { readonly kind: "adopt"; readonly op: KeptOp }
  | { readonly kind: "start" };

/** Start one or not. The remembered operation counts while the server says it runs: a live upgrade is a new server that
 * took it over, under the same id, and a restarted one no longer lists it (ids are never used again). A watcher someone started by hand, the one that owns the item, is adopted rather than doubled. */
export function decide(kept: KeptOp | undefined, server: ServerView): Decision {
  if (kept !== undefined && server.running.has(kept.operationId)) {
    return { kind: "running", op: { ...kept, daemonInstanceId: server.daemonInstanceId } };
  }
  const owner = server.itemOwnerOp;
  if (owner !== undefined && server.running.has(owner)) {
    return { kind: "adopt", op: { operationId: owner, daemonInstanceId: server.daemonInstanceId } };
  }
  return { kind: "start" };
}

/** The add-on as `bctl addon list --json` says it: is it turned on, and the process it runs as (none yet: undefined). */
export function addonIn(list: unknown): { readonly on: boolean; readonly processId: string | undefined } | undefined {
  const all = isRecord(list) ? records(list, "addons") : Array.isArray(list) ? list.filter(isRecord) : [];
  const mine = all.find((a) => str(a, "name") === ADDON);
  return mine === undefined ? undefined : { on: mine["enabled"] !== false, processId: str(mine, "processId") };
}

/** The watchers that must end once the add-on keeps one: the server takes back only its own add-on's process, so the
 * timer's (or one started by hand) would go on beside it and show everything twice. */
export function leftovers(kept: KeptOp | undefined, server: ServerView, addonProcess: string): string[] {
  const ours = `op-${addonProcess}`;
  return [...new Set([...(kept === undefined ? [] : [kept.operationId]), ...server.itemOwnerOps])]
    .filter((id) => id !== ours && server.running.has(id));
}

/** What a restart does. `end` are the watchers to end first; then the add-on, or else the timer or ensure, starts one. */
export type Restart =
  | { readonly kind: "none" }
  | { readonly kind: "addon"; readonly end: readonly string[] }
  | { readonly kind: "watcher"; readonly end: readonly string[] };

/** Every running watcher is on the code it was started with, so all of them go and one comes back, from its keeper. */
export function restartPlan(addon: ReturnType<typeof addonIn>, kept: KeptOp | undefined, server: ServerView): Restart {
  const own = addon?.on === true ? addon.processId : undefined;
  const others = leftovers(kept, server, own ?? "");
  if (others.length === 0 && (own === undefined || !server.running.has(`op-${own}`))) return { kind: "none" };
  return { kind: addon?.on === true ? "addon" : "watcher", end: others };
}

/** `bctl op list` and `bctl status list --json`, read into a ServerView. */
export function serverView(opList: unknown, statusList: unknown): ServerView | undefined {
  if (!isRecord(opList)) return undefined;
  const daemonInstanceId = str(opList, "daemonInstanceId");
  if (daemonInstanceId === undefined) return undefined;
  const running = new Set<string>();
  for (const op of records(opList, "operations")) {
    const id = str(op, "operationId");
    if (id !== undefined && op["done"] !== true && str(op, "state") === "running") running.add(id);
  }
  const items = isRecord(statusList) ? records(statusList, "items")
    : Array.isArray(statusList) ? statusList.filter(isRecord) : [];
  const itemOwnerOps = items.filter((i) => str(i, "key") === ITEM_KEY).map((i) => str(i, "ownerProcessId"))
    .filter((p) => p !== undefined).map((p) => `op-${p}`);
  return { daemonInstanceId, running, itemOwnerOps, itemOwnerOp: itemOwnerOps.find((id) => running.has(id)) ?? itemOwnerOps[0] };
}

export function stateFile(home: string = homedir()): string {
  return join(home, ".local", "state", "beagle-term-utils", "ai-usage-status.json");
}

function readKept(file: string): KeptOp | undefined {
  try {
    const v = parseJson(readFileSync(file, "utf8"));
    if (!isRecord(v)) return undefined;
    const operationId = str(v, "operationId");
    const daemonInstanceId = str(v, "daemonInstanceId");
    return operationId === undefined || daemonInstanceId === undefined ? undefined : { operationId, daemonInstanceId };
  } catch {
    return undefined;
  }
}

function writeKept(file: string, op: KeptOp): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(op)}\n`);
  // Rename on write: a crash leaves the old record or the new one, never half of one.
  renameSync(tmp, file);
}

async function bctlJson(args: readonly string[]): Promise<unknown> {
  const r = await run(BEAGLECTL, args, { timeoutMs: 20_000 });
  return r.code === 0 ? parseJson(r.stdout) : undefined;
}

/** The ai-usage the keeper should start: this one. */
function selfCommand(): string {
  return process.env["AI_USAGE_BIN"] ?? join(homedir(), ".local", "bin", "ai-usage");
}

/** Whether this BeagleTerm keeps add-ons (`bctl addon list` answers). */
async function addonsAvailable(): Promise<boolean> {
  const r = await run(BEAGLECTL, ["addon", "list", "--json"], { timeoutMs: 20_000 });
  return r.code === 0;
}

/** The watcher's `bctl op start` arguments. Where this bctl knows them (its help says so), the watcher is a service
 * (`--service`: it never ends, so tman books it as one rather than as a queued run) that is not re-run after a server
 * replace cuts it off (`--once`: the keeper starts it again on the new server, and a re-run would be a second copy). */
export function startArgs(bctlHelp: string, bin: string): string[] {
  const flags = ["--service", "--once"].filter((f) => bctlHelp.includes(`[${f}]`));
  return ["op", "start", "--name", WATCHER, ...flags, "--tag", WATCHER, "--", bin, "--status"];
}

async function ensure(out: (s: string) => void): Promise<number> {
  const file = stateFile();
  const ops = await bctlJson(["op", "list"]);
  const view = serverView(ops, await bctlJson(["status", "list", "--json"]));
  if (view === undefined) {
    out("ai-usage service: no BeagleTerm session server answered; nothing started");
    return 1;
  }
  const d = decide(readKept(file), view);
  if (d.kind === "running") return 0;
  if (d.kind === "adopt") {
    writeKept(file, d.op);
    out(`ai-usage service: kept the running watcher (${d.op.operationId})`);
    return 0;
  }
  const help = await run(BEAGLECTL, ["--help"], { timeoutMs: 20_000 });
  const r = await run(BEAGLECTL, startArgs(`${help.stdout}${help.stderr}`, selfCommand()), { timeoutMs: 30_000 });
  const started = r.code === 0 ? parseJson(r.stdout) : undefined;
  const id = isRecord(started) ? str(started, "operationId") : undefined;
  if (id === undefined) {
    out(`ai-usage service: could not start the watcher: ${r.stderr.trim() || `bctl exited ${String(r.code)}`}`);
    return 1;
  }
  writeKept(file, { operationId: id, daemonInstanceId: view.daemonInstanceId });
  out(`ai-usage service: started the watcher (${id})`);
  return 0;
}

/** End an operation and wait until it has ended: one still going would count as the running watcher. Returns the error
 * text, or undefined. */
async function endOp(id: string): Promise<string | undefined> {
  const cancel = await run(BEAGLECTL, ["op", "cancel", id], { timeoutMs: 30_000 });
  if (cancel.code !== 0) return cancel.stderr.trim() || `bctl exited ${String(cancel.code)}`;
  // 124: it still runs; 75: the server had no place for the wait. Any other code says that it is over.
  const wait = await run(BEAGLECTL, ["op", "wait", id, "--timeout", "30"], { timeoutMs: 40_000 });
  return wait.code === null || wait.code === 124 || wait.code === 75 ? "it has not ended yet" : undefined;
}

async function restart(out: (s: string) => void): Promise<number> {
  const list = await run(BEAGLECTL, ["op", "list"], { timeoutMs: 20_000 });
  if (list.code === null && list.stderr.includes("ENOENT")) {
    out("ai-usage service: no BeagleTerm here, so no watcher to restart");
    return 0;
  }
  // Both are needed: without the items, a watcher started by hand would pass for none.
  const items = await bctlJson(["status", "list", "--json"]);
  const view = items === undefined ? undefined : serverView(parseJson(list.stdout), items);
  if (view === undefined) {
    out("ai-usage service: no BeagleTerm session server answered; nothing restarted");
    return 1;
  }
  const plan = restartPlan(addonIn(await bctlJson(["addon", "list", "--json"])), readKept(stateFile()), view);
  if (plan.kind === "none") {
    out("ai-usage service: no watcher runs, so none was restarted");
    return 0;
  }
  for (const id of plan.end) {
    const error = await endOp(id);
    if (error !== undefined) {
      out(`ai-usage service: the watcher ${id} was not restarted and may still run the earlier code: ${error}`);
      return 1;
    }
  }
  if (plan.kind === "addon") {
    const r = await run(BEAGLECTL, ["addon", "restart", ADDON], { timeoutMs: 60_000 });
    if (r.code !== 0) {
      out(`ai-usage service: the add-on ${ADDON} was not restarted: ${r.stderr.trim() || `bctl exited ${String(r.code)}`}`);
      return 1;
    }
    out(`ai-usage service: restarted the add-on ${ADDON}`);
    return 0;
  }
  if (!existsSync(join(unitDir(), `${UNIT}.timer`))) return ensure(out);
  // Through the timer's own unit, as install does: systemd runs one at a time, so a tick just now cannot start a second.
  if (!(await systemctl(["start", `${UNIT}.service`]))) {
    out(`ai-usage service: the earlier watcher ended, but the timer could not start a new one: journalctl --user -u ${UNIT}.service says why`);
    return 1;
  }
  out(`ai-usage service: restarted the watcher, through ${UNIT}.timer`);
  return 0;
}

function unitDir(): string {
  return join(process.env["XDG_CONFIG_HOME"] ?? join(homedir(), ".config"), "systemd", "user");
}

/** The timer's two units. Only the instance name is carried over from this terminal (never a token): ensure finds the
 * session server the same way any bctl outside a terminal does. */
export function timerUnits(bin: string, instance: string | undefined): { service: string; timer: string } {
  const env = instance === undefined || instance === "" ? "" : `Environment=BEAGLETERM_INSTANCE=${instance}\n`;
  return {
    service: `[Unit]\nDescription=Keep ai-usage's BeagleTerm status item running\n\n[Service]\nType=oneshot\n${env}ExecStart=${bin} service ensure\n`,
    timer: `[Unit]\nDescription=Keep ai-usage's BeagleTerm status item running\n\n[Timer]\nOnBootSec=1min\nOnUnitActiveSec=1min\n\n[Install]\nWantedBy=timers.target\n`,
  };
}

async function systemctl(args: readonly string[]): Promise<boolean> {
  return (await run("systemctl", ["--user", ...args], { timeoutMs: 30_000 })).code === 0;
}

async function install(out: (s: string) => void): Promise<number> {
  const bin = selfCommand();
  if (await addonsAvailable()) {
    // Who runs the watcher now: it is ended only once the add-on's own runs.
    const file = stateFile();
    const before = serverView(await bctlJson(["op", "list"]), await bctlJson(["status", "list", "--json"]));
    if (addonIn(await bctlJson(["addon", "list", "--json"])) === undefined) {
      // BeagleTerm asks the user in its window, for up to a minute: giving up sooner would leave an answer nobody hears.
      out("ai-usage service: BeagleTerm may ask you in its window whether to add it");
      const r = await run(BEAGLECTL, ["addon", "add", ADDON, "--", bin, "--status"], { timeoutMs: 90_000 });
      if (r.code !== 0) {
        out(`ai-usage service: not installed as an add-on, nothing changed: ${r.stderr.trim()}`);
        return 1;
      }
    }
    const now = addonIn(await bctlJson(["addon", "list", "--json"]));
    if (now?.on !== true || now.processId === undefined) {
      out(`ai-usage service: the add-on ${ADDON} ${now?.on === false ? "is turned off" : "is not running yet"}, so what kept the watcher is left as it was (bctl addon list says more)`);
      return 1;
    }
    // The timer first: it would start the old one again.
    await removeTimer();
    for (const id of before === undefined ? [] : leftovers(readKept(file), before, now.processId)) {
      const ended = await run(BEAGLECTL, ["op", "cancel", id], { timeoutMs: 30_000 });
      if (ended.code !== 0) {
        out(`ai-usage service: the add-on runs, but the earlier watcher ${id} was not ended: ${ended.stderr.trim()}`);
        return 1;
      }
    }
    rmSync(file, { force: true });
    out("ai-usage service: installed as a BeagleTerm add-on (bctl addon list shows it)");
    return 0;
  }
  if (platform() !== "linux" || !(await systemctl(["--version"]))) {
    out(`ai-usage service: this BeagleTerm has no add-ons and this host has no systemd user manager.\nStarted it once; after a BeagleTerm restart run: ai-usage service ensure`);
    return ensure(out);
  }
  const units = timerUnits(bin, process.env["BEAGLETERM_INSTANCE"]);
  mkdirSync(unitDir(), { recursive: true });
  writeFileSync(join(unitDir(), `${UNIT}.service`), units.service);
  writeFileSync(join(unitDir(), `${UNIT}.timer`), units.timer);
  if (!(await systemctl(["daemon-reload"])) || !(await systemctl(["enable", "--now", `${UNIT}.timer`]))) {
    out("ai-usage service: could not enable the systemd user timer");
    return 1;
  }
  // The first run is the keeper's own, not this terminal's: a terminal has a PATH and variables the timer does not, so
  // only this proves the timer can do it. It also cannot start a second watcher beside the timer's first run.
  if (!(await systemctl(["start", `${UNIT}.service`]))) {
    out(`ai-usage service: installed, but the timer could not keep the watcher: journalctl --user -u ${UNIT}.service says why`);
    return 1;
  }
  out(`ai-usage service: kept by the systemd user timer ${UNIT}.timer (every minute)`);
  return 0;
}

async function removeTimer(): Promise<void> {
  const timer = join(unitDir(), `${UNIT}.timer`);
  if (!existsSync(timer)) return;
  await systemctl(["disable", "--now", `${UNIT}.timer`]);
  rmSync(timer, { force: true });
  rmSync(join(unitDir(), `${UNIT}.service`), { force: true });
  await systemctl(["daemon-reload"]);
}

async function remove(out: (s: string) => void): Promise<number> {
  if (await addonsAvailable()) await run(BEAGLECTL, ["addon", "remove", ADDON], { timeoutMs: 30_000 });
  await removeTimer();
  const file = stateFile();
  const kept = readKept(file);
  if (kept !== undefined) await run(BEAGLECTL, ["op", "cancel", kept.operationId], { timeoutMs: 30_000 });
  rmSync(file, { force: true });
  out("ai-usage service: removed; the status item goes with its watcher");
  return 0;
}

/** Whether the timer's last run failed: it is installed and keeps nothing, however well the watcher runs now. */
export function lastRunFailed(show: string): boolean {
  const result = /^Result=(.*)$/m.exec(show)?.[1];
  return result !== undefined && result !== "" && result !== "success";
}

/** What keeps the watcher, in words: the add-on only where it is registered and on. A BeagleTerm that has add-ons, but not
 * this one, leaves it to the timer installed before. */
export function keeperWords(addon: { readonly on: boolean } | undefined, timer: boolean, failed: boolean): string {
  if (addon?.on === true) return "a BeagleTerm add-on";
  if (failed) return `nothing: the last run of ${UNIT}.timer failed (journalctl --user -u ${UNIT}.service)`;
  return timer ? `the systemd user timer ${UNIT}.timer` : "nothing (ai-usage service install)";
}

async function check(out: (s: string) => void): Promise<number> {
  const addon = await addonsAvailable() ? addonIn(await bctlJson(["addon", "list", "--json"])) : undefined;
  const timer = addon?.on !== true && existsSync(join(unitDir(), `${UNIT}.timer`));
  const failed = timer && lastRunFailed((await run("systemctl", ["--user", "show", "-p", "Result", `${UNIT}.service`], { timeoutMs: 30_000 })).stdout);
  const view = serverView(await bctlJson(["op", "list"]), await bctlJson(["status", "list", "--json"]));
  const owner = view?.itemOwnerOp;
  const running = view !== undefined && owner !== undefined && view.running.has(owner);
  out(`${running ? "running" : "not running"} · kept by ${keeperWords(addon, timer, failed)}`);
  return running && !failed ? 0 : 1;
}

export async function serviceMain(argv: readonly string[]): Promise<number> {
  const out = (s: string): void => {
    process.stdout.write(`${s}\n`);
  };
  switch (argv[0]) {
    case "install": return install(out);
    case "ensure": return ensure(out);
    case "check": return check(out);
    case "restart": return restart(out);
    case "remove": return remove(out);
    case undefined:
    default:
      process.stderr.write(`${SERVICE_USAGE}\n`);
      return argv[0] === "--help" || argv[0] === "-h" ? 0 : 2;
  }
}
