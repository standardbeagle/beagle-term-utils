// Runs probe.ts on this host and, over ssh, on every machines-list row, in parallel.

import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { fileURLToPath } from "node:url";
import { isRecord, parseJson } from "../lib/json.ts";
import { type MachineRow, readMachines } from "../lib/machines.ts";
import { run } from "../lib/proc.ts";
import { readConfig } from "../lib/config.ts";
import { latestFile, readLatest } from "../lib/latest.ts";
import { buildModel, claudeNames, dropDuplicateHosts, hereHost, type HostProbe, parseLatest, type UsageModel, withBurn } from "./model.ts";
import { recordEstimates } from "./estimates.ts";
import type { ForecastOptions } from "./forecast.ts";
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

/** The last full collection, which a re-check of one host updates. */
let last: { readonly here: HostProbe; readonly there: readonly HostProbe[] } | undefined;

export async function collect(): Promise<UsageModel> {
  const source = readFileSync(PROBE_FILE, "utf8");
  const [here, there] = await Promise.all([probeHere(source), Promise.all(readMachines().map((m) => probeRow(m, source)))]);
  last = { here, there };
  return withRecord(buildModel(dropDuplicateHosts(here, there), Date.now(), hereHost(here, there)));
}

/** The user's order (config), and the names the last view knew: the readings hold ids only. */
function forecastOptions(): ForecastOptions {
  return { order: readConfig().claudeOrder, known: claudeNames(readLatest(latestFile("ai-usage"), parseLatest)?.model) };
}

/** Record the model's readings (samples.ts), give it what everything recorded says about the time ahead, and record that
 * estimate too (estimates.ts). */
function withRecord(m: UsageModel): UsageModel {
  const samples = recordSamples(samplesOf(m), m.at);
  const out = withBurn(m, samples, m.at, forecastOptions());
  recordEstimates(out.claude, samples, m.at);
  return out;
}

/** Probe one host again and rebuild the model with its new answer, the other hosts as last read. */
export async function recheck(host: string): Promise<UsageModel | Error> {
  if (last === undefined) return new Error("nothing collected yet");
  const source = readFileSync(PROBE_FILE, "utf8");
  if (host === last.here.host) {
    last = { ...last, here: await probeHere(source) };
  } else {
    const row = readMachines().find((m) => m.label === host);
    if (row === undefined) return new Error(`${host} is not in the machines list`);
    const probe = await probeRow(row, source);
    const prev = last;
    last = { here: prev.here, there: prev.there.map((p) => (p.host === host ? probe : p)) };
  }
  // Not recorded: the other hosts' answers are the last round's, and stamping them now would flatten their rates.
  const m = buildModel(dropDuplicateHosts(last.here, last.there), Date.now(), hereHost(last.here, last.there));
  return withBurn(m, readSamples(), m.at, forecastOptions());
}
