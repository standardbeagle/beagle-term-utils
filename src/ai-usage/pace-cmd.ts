// `ai-usage pace`: the pace report (pace.ts) for scripts and launchers.
//
//   ai-usage pace              the choice, then each paced account: on, over or under pace, and when it runs empty
//   ai-usage pace --json       the report as JSON (pace.ts PaceReport, with `here` and `launch`)
//   ai-usage pace --here       choose only among the Claude accounts signed in on this host (its Linux side)
//   ai-usage pace --launch     one line for a launcher: CLAUDE_CONFIG_DIR=<dir>, or CLAUDE_CONFIG_DIR= for the default
//                              ~/.claude; implies --here
//   ai-usage pace --agent      with --launch: the account a new agent starts on (agent-pick.ts). It keeps to claudeCaps and
//                              has no fallback: with no account left, exit 1 and the reason on stderr
//   ai-usage pace --max-age s  use the last reading when it is at most s seconds old (default 600), else read now
//
// Exit: 0 an account has room under its pace; 1 over pace (none has room; --launch still prints the fallback, if any);
// 2 usage; 3 nothing to choose from (no reading, or no Claude account here).

import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { latestFile, readLatest, writeLatest } from "../lib/latest.ts";
import { learnFormats } from "../lib/viewer.ts";
import { agentPick } from "./agent-pick.ts";
import { collect } from "./collect.ts";
import { type AccountView, parseLatest, type UsageModel } from "./model.ts";
import { paceReport, type PaceReport, paceText } from "./pace.ts";

export const PACE_USAGE = `ai-usage pace — is the fleet over its AI budget, and which Claude account should a new session use

  ai-usage pace              the choice, then every paced account: on, over or under pace, and when it runs empty
  ai-usage pace --json       the same as JSON, for scripts and agents
  ai-usage pace --here       choose among the Claude accounts signed in on this host only
  ai-usage pace --launch     one line for a launcher: CLAUDE_CONFIG_DIR=<dir> (empty: the default ~/.claude)
  ai-usage pace --agent      the choice for an agent: capped accounts are empty at their cap (config claudeCaps), and with
                             none left there is no fallback: exit 1, the reason on stderr
  ai-usage pace --max-age s  use the last reading if at most s seconds old (default 600), else read now

The budget: a Claude Max account's week is paced to last 5/7 of the week (0.83% an hour), Codex's the whole week.
The choice: the Claude account that resets soonest and still has room under its pace line (use it or lose it).
Exit 0: an account has room. 1: over pace, none has (--launch prints the fallback). 3: nothing to choose from.`;

/** Where each account can be started on `here`: "" for the default config dir, else the acct:<name> dir. The default wins. */
export function launchDirs(m: UsageModel, here: string, accountsDir: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const a of m.accounts) {
    if (a.tool !== "claude") continue;
    for (const place of a.hosts) {
      const [host, where] = place.split(" ");
      if (host !== here) continue;
      if (where === undefined) out.set(a.id, "");
      else if (where.startsWith("acct:") && !out.has(a.id)) out.set(a.id, join(accountsDir, where.slice("acct:".length)));
    }
  }
  return out;
}

/** The same for an agent: its account's own folder first, since `claude-switch` can sign the default one in to another
 * account under a running session; and no sign-in that has ended. */
export function agentDirs(m: UsageModel, now: number, accountsDir: string): Map<string, string> {
  const live = m.accounts.map((a) => ({ ...a, hosts: a.hosts.filter((place) => (a.loginEnds?.[place] ?? Infinity) > now) }));
  const own = live.map((a) => ({ ...a, hosts: a.hosts.filter((place) => place.includes(" acct:")) }));
  const dirs = (accounts: AccountView[]): Map<string, string> => launchDirs({ ...m, accounts }, m.here ?? "", accountsDir);
  return new Map([...dirs(live), ...dirs(own)]);
}

export interface PaceAnswer {
  readonly report: PaceReport;
  readonly here?: string;
  /** --launch: the config dir to start claude with ("" default), when there is any account to start. */
  readonly launch?: string;
  /** For an agent with nowhere to start: why, account by account. */
  readonly why?: string;
  readonly code: number;
}

function agentAnswer(m: UsageModel, now: number, opts: { here: boolean; accountsDir: string }): PaceAnswer {
  const dirs = opts.here ? agentDirs(m, now, opts.accountsDir) : undefined;
  const isHere = (place: string): boolean => place === m.here || place.startsWith(`${m.here ?? ""} acct:`);
  const elsewhere = (a: AccountView): string | undefined =>
    dirs === undefined || dirs.has(a.id) ? undefined : a.hosts.some(isHere) ? "its sign-in here has ended" : "not signed in here";
  const { pick, why } = agentPick(m, now, elsewhere);
  const { pick: _pick, fallback: _fallback, byOrder: _order, roomier: _roomier, ...report } = paceReport(m, now);
  const launch = pick === undefined ? undefined : dirs?.get(pick);
  return {
    report: { ...report, ...(pick === undefined ? {} : { pick }) },
    ...(m.here === undefined ? {} : { here: m.here }), ...(launch === undefined ? {} : { launch }), ...(why === undefined ? {} : { why }),
    code: pick === undefined ? 1 : 0,
  };
}

export function answer(m: UsageModel, now: number, opts: { here: boolean; accountsDir: string; agent?: boolean }): PaceAnswer {
  if (opts.agent === true) return agentAnswer(m, now, opts);
  const dirs = opts.here ? launchDirs(m, m.here ?? "", opts.accountsDir) : undefined;
  const report = paceReport(m, now, dirs === undefined ? undefined : new Set(dirs.keys()));
  const chosen = report.pick ?? report.fallback;
  const launch = chosen === undefined ? undefined : dirs?.get(chosen);
  const code = report.pick !== undefined ? 0 : chosen !== undefined ? 1 : 3;
  return { report, ...(m.here === undefined ? {} : { here: m.here }), ...(launch === undefined ? {} : { launch }), code };
}

async function model(maxAgeS: number): Promise<UsageModel> {
  const file = latestFile("ai-usage");
  const last = readLatest(file, parseLatest);
  if (last !== undefined && Date.now() - last.at <= maxAgeS * 1000) return last.model;
  const m = await collect();
  writeLatest(file, m, m.at);
  return m;
}

export async function paceMain(argv: readonly string[]): Promise<number> {
  let v;
  try {
    v = parseArgs({
      args: [...argv],
      options: {
        json: { type: "boolean", default: false },
        here: { type: "boolean", default: false },
        launch: { type: "boolean", default: false },
        agent: { type: "boolean", default: false },
        "max-age": { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
      strict: true,
    }).values;
  } catch (e) {
    process.stderr.write(`ai-usage pace: ${e instanceof Error ? e.message : String(e)}\n\n${PACE_USAGE}\n`);
    return 2;
  }
  if (v.help) {
    process.stdout.write(`${PACE_USAGE}\n`);
    return 0;
  }
  const maxAge = v["max-age"] === undefined ? 600 : Number(v["max-age"]);
  if (!Number.isFinite(maxAge) || maxAge < 0) {
    process.stderr.write("ai-usage pace: --max-age takes a number of seconds\n");
    return 2;
  }
  const accountsDir = process.env["CLAUDE_ACCOUNTS_DIR"] ?? join(homedir(), ".claude-accounts");
  const m = await model(maxAge);
  const a = answer(m, Date.now(), { here: v.here || v.launch, agent: v.agent, accountsDir });
  if (v.json) {
    process.stdout.write(`${JSON.stringify({ ...a.report, ...(a.here === undefined ? {} : { here: a.here }), ...(a.launch === undefined ? {} : { launch: a.launch }), ...(a.why === undefined ? {} : { why: a.why }) })}\n`);
  } else if (v.agent && a.why !== undefined) {
    process.stderr.write(`no Claude account for an agent: ${a.why}\n`);
  } else if (v.launch) {
    if (a.launch !== undefined) process.stdout.write(`CLAUDE_CONFIG_DIR=${a.launch}\n`);
  } else {
    await learnFormats();
    const labels = new Map(a.report.accounts.map((p) => [p.id, p.label]));
    process.stdout.write(`${paceText(a.report, (id) => labels.get(id) ?? id)}\n`);
  }
  return a.code;
}
