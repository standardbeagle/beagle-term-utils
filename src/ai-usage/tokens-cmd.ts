// `ai-usage tokens`: reads every host's agent logs with tokens-probe.ts (here, and over ssh on each machines-list row)
// and shows the report (tokens.ts, tokens-render.ts).

import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { fileURLToPath } from "node:url";
import { isRecord, parseJson } from "../lib/json.ts";
import { readMachines } from "../lib/machines.ts";
import { run } from "../lib/proc.ts";
import { runView } from "../lib/view.ts";
import { PANEL_CSS } from "./panel.ts";
import type { TokensProbe } from "./tokens-probe.ts";
import { renderBody, renderText, subText, TOKENS_CSS } from "./tokens-render.ts";
import { buildReport, type TokensHost, type TokensReport, usd } from "./tokens.ts";

export const TOKENS_USAGE = `ai-usage tokens — where the fleet's AI tokens go, and what to change first

  ai-usage tokens             the last 2 days on every machines-list host; inside BeagleTerm also as a panel
  ai-usage tokens --days <n>  another period (0.1 to 90; a week of heavy use is gigabytes of logs per host)
  ai-usage tokens --here      this host only
  ai-usage tokens --json      the report as JSON (tokens.ts TokensReport)
  ai-usage tokens --no-panel  text only

It reads the logs Claude Code, Codex and opencode keep on each host, and shows:
  - per provider and model, project and agent type: calls, tokens, the share that came from the cache, cost
  - compaction: from what size to what size, and what compacting earlier would have saved
  - the prompt cache: what was paid for twice, and why
  - prompts: what they were made of (tool output, instructions, listings, replies), priced by how often it was re-sent;
    and prompts sent word for word again and again
No prompt text leaves a host: sizes, counts, names and session ids do. Cost is the API list price, as a common scale.`;

const PROBE_FILE = fileURLToPath(new URL("./tokens-probe.ts", import.meta.url));
const TIMEOUT_MS = 300_000;

function isTokensProbe(v: unknown): v is TokensProbe {
  return isRecord(v) && typeof v["machineId"] === "string" && Array.isArray(v["rows"]) && isRecord(v["tools"]) && Array.isArray(v["sessions"]);
}

export function readTokensOutput(host: string, r: { code: number | null; stdout: string; stderr: string; timedOut: boolean }): TokensHost {
  const v = parseJson(r.stdout.trim().split("\n").at(-1) ?? "");
  if (r.code === 0 && isTokensProbe(v)) return { host, result: v };
  if (r.timedOut) return { host, error: `not read in ${String(TIMEOUT_MS / 1000)} s; try fewer --days` };
  const err = r.stderr.trim();
  if (/node: (command )?not found/.test(err)) return { host, error: "no node on this host (install node >= 26 there)" };
  const last = err.split("\n").at(-1) ?? "";
  if (r.code === 255) return { host, error: `unreachable: ${last === "" ? "ssh failed" : last}` };
  return { host, error: last === "" ? `the reader exited ${String(r.code)}` : last };
}

export async function collectTokens(days: number, hereOnly: boolean): Promise<TokensReport> {
  const input = readFileSync(PROBE_FILE, "utf8");
  const at = Date.now();
  const since = Math.round(at - days * 86_400_000);
  const opts = { input, timeoutMs: TIMEOUT_MS };
  const remote = `bash -lc 'AI_TOKENS_SINCE=${String(since)} exec node --input-type=module-typescript -'`;
  const here = run("env", [`AI_TOKENS_SINCE=${String(since)}`, process.execPath, "--input-type=module-typescript", "-"], opts).then((r) => readTokensOutput(hostname(), r));
  const there = (hereOnly ? [] : readMachines()).map(async (m) =>
    readTokensOutput(m.label, await run("ssh", ["-o", "ConnectTimeout=8", "-o", "BatchMode=yes", m.target, remote], opts)));
  return buildReport(once([await here, ...(await Promise.all(there))]), since, at);
}

/** Each machine once: this host is usually in the machines list too, and there under the name its owner gave it. */
export function once(hosts: readonly TokensHost[]): TokensHost[] {
  return hosts.filter((h, i) => h.result === undefined || !hosts.slice(i + 1).some((o) => o.result?.machineId === h.result?.machineId));
}

/** Takes `--days <n>` and `--here` out of the arguments; the view reads the rest. */
export function tokensArgs(argv: readonly string[]): { days: number; here: boolean; rest: string[] } | Error {
  const rest: string[] = [];
  let days = 2;
  let here = false;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i] ?? "";
    if (a === "--here") here = true;
    else if (a === "--days" || a.startsWith("--days=")) {
      const v = a === "--days" ? argv[(i += 1)] : a.slice("--days=".length);
      days = Number(v);
      if (v === undefined || v === "" || !(days >= 0.1 && days <= 90)) return new Error("--days takes a number of days from 0.1 to 90");
    } else rest.push(a);
  }
  return { days, here, rest };
}

export async function tokensMain(argv: readonly string[]): Promise<number> {
  const a = tokensArgs(argv);
  if (a instanceof Error) {
    process.stderr.write(`ai-usage tokens: ${a.message}\n\n${TOKENS_USAGE}\n`);
    return 2;
  }
  const line = (r: TokensReport): string => `${usd(r.usd)} at list price${r.findings[0] === undefined ? "" : ` · first: ${r.findings[0].title}`}`;
  return runView(
    {
      name: "ai-tokens", title: "AI tokens", defaultIntervalS: 3600, usage: TOKENS_USAGE,
      collect: () => collectTokens(a.days, a.here),
      text: renderText, body: renderBody, css: PANEL_CSS + TOKENS_CSS, sub: subText, brief: line, pin: line,
      unreadable: (r) => r.hosts.some((h) => h.error !== undefined),
    },
    a.rest,
  );
}
