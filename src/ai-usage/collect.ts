// Runs probe.ts on this host and, over ssh, on every machines-list row, in parallel.

import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { fileURLToPath } from "node:url";
import { isRecord, parseJson } from "../lib/json.ts";
import { type MachineRow, readMachines } from "../lib/machines.ts";
import { run } from "../lib/proc.ts";
import { readConfig } from "../lib/config.ts";
import { buildModel, dropDuplicateHosts, hereHost, type HostProbe, type UsageModel, withBurn, withOwnAnswers } from "./model.ts";
import { afterRound, ALL, asked, readAsks, skips, writeAsks } from "./gate.ts";
import { recordEstimates } from "./estimates.ts";
import { readNames, recordNames } from "./names.ts";
import { readSamples, recordSamples, samplesOf } from "./samples.ts";
import type { ProbeResult } from "./probe.ts";

const PROBE_FILE = fileURLToPath(new URL("./probe.ts", import.meta.url));
const HOST_TIMEOUT_MS = 60_000;
// node reads the probe from stdin as TypeScript; a login shell, so fnm's node is on PATH.
const REMOTE = "bash -lc 'AI_USAGE_PROBE_RUN=1 exec node --input-type=module-typescript -'";

function isProbeResult(v: unknown): v is ProbeResult {
  return isRecord(v) && typeof v["machineId"] === "string" && Array.isArray(v["accounts"]);
}

export { parseMachines } from "../lib/machines.ts";

export function readProbeOutput(host: string, code: number | null, stdout: string, stderr: string, timedOut: boolean): HostProbe {
  const lastLine = stdout.trim().split("\n").at(-1) ?? "";
  const v = parseJson(lastLine);
  if (code === 0 && isProbeResult(v)) return { host, result: v };
  if (timedOut) return { host, error: `no answer in ${String(HOST_TIMEOUT_MS / 1000)} s` };
  const err = stderr.trim();
  if (/node: (command )?not found/.test(err)) return { host, error: "no node on this host (install node >= 26 there)" };
  if (code === 255) return { host, error: `unreachable: ${err.split("\n").at(-1) ?? "ssh failed"}` };
  return { host, error: err.split("\n").at(-1) ?? `probe exited ${String(code)}` };
}

async function probeOn(host: string, cmd: string, args: readonly string[], source: string): Promise<HostProbe> {
  const r = await run(cmd, args, { input: source, timeoutMs: HOST_TIMEOUT_MS });
  return readProbeOutput(host, r.code, r.stdout, r.stderr, r.timedOut);
}

function probeHere(source: string): Promise<HostProbe> {
  return probeOn(hostname(), process.execPath, ["--input-type=module-typescript", "-"], source);
}

function probeRow(m: MachineRow, source: string): Promise<HostProbe> {
  return probeOn(m.label, "ssh", ["-o", "ConnectTimeout=8", "-o", "BatchMode=yes", m.target, REMOTE], source);
}

/** The probe, told which Claude accounts not to ask for (gate.ts). */
export function probeSource(skip: readonly string[]): string {
  return `globalThis.AI_USAGE_SKIP = ${JSON.stringify(skip)};\n${readFileSync(PROBE_FILE, "utf8")}`;
}

/** The last full collection, which a re-check of one host updates. */
let last: { readonly here: HostProbe; readonly there: readonly HostProbe[] } | undefined;

export async function collect(): Promise<UsageModel> {
  const now = Date.now();
  const asks = readAsks();
  const skip = skips(asks, now);
  const mine = !skip.includes(ALL);
  if (mine) writeAsks({ ...asks, roundAt: now });
  // This host first: what its own sign-ins answer for, no other host asks again.
  const here = await probeHere(probeSource(skip));
  const rest = probeSource([...skip, ...asked([here])]);
  const there = withOwnAnswers(here, await Promise.all(readMachines().map((m) => probeRow(m, rest))));
  if (mine) writeAsks(afterRound(readAsks(), [here, ...there], Date.now()));
  last = { here, there };
  return withRecord(buildModel(dropDuplicateHosts(here, there), Date.now(), hereHost(here, there)));
}

/** Record the model's readings (samples.ts) and account names (names.ts), give it what everything recorded says about the
 * time ahead, and record that estimate too (estimates.ts). */
function withRecord(m: UsageModel): UsageModel {
  const samples = recordSamples(samplesOf(m), m.at);
  const { claudeOrder: order, claudeAccounts: declared, claudeCaps: caps } = readConfig();
  const known = recordNames(m, declared);
  const out = withBurn(m, samples, m.at, { order, declared, caps, known });
  recordEstimates(out.claude, samples, m.at);
  return out;
}

/** Probe one host again and rebuild the model with its new answer, the other hosts as last read. It asks about Claude
 * under the same limit as a round (gate.ts), and what it was told counts for the next one. */
export async function recheck(host: string): Promise<UsageModel | Error> {
  if (last === undefined) return new Error("nothing collected yet");
  // This machine is probed here, whatever its row is called and whether or not ssh reaches it. A row can carry its name
  // and be another machine.
  const machine = last.there.find((p) => p.host === host)?.result?.machineId;
  const other = machine !== undefined && last.here.result !== undefined && machine !== last.here.result.machineId;
  const own = !other && (host === last.here.host || host === hereHost(last.here, last.there));
  const row = own ? undefined : readMachines().find((m) => m.label === host);
  if (!own && row === undefined) return new Error(`${host} is not in the machines list`);
  const now = Date.now();
  const asks = readAsks();
  const skip = skips(asks, now);
  const mine = !skip.includes(ALL);
  if (mine) writeAsks({ ...asks, roundAt: now });
  const source = probeSource(skip);
  const probe = row === undefined ? await probeHere(source) : await probeRow(row, source);
  const at = Date.now();
  if (mine) writeAsks(afterRound(readAsks(), [probe], at));
  // Recorded, since the next round leaves an account just asked for alone and shows its last recorded reading. This host's
  // answer only: the others' are the last round's, and stamping them now would flatten their rates.
  recordSamples(samplesOf(buildModel([probe], at)), at);
  // Read after the wait: a round may have ended meanwhile. This machine's row stands for it (dropDuplicateHosts), so it gets the answer too.
  last = { here: own ? probe : last.here, there: last.there.map((p) => (p.host === host ? { ...probe, host } : p)) };
  const m = buildModel(dropDuplicateHosts(last.here, last.there), Date.now(), hereHost(last.here, last.there));
  const { claudeOrder: order, claudeAccounts: declared, claudeCaps: caps } = readConfig();
  return withBurn(m, readSamples(), m.at, { order, declared, caps, known: readNames() });
}
