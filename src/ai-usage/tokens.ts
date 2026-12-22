// `ai-usage tokens`: the hosts' readings (tokens-probe.ts) as one report, and what to change first. Pure.

import {
  BANDS, LIMITS, PRICES, type RepeatedPrompt, type SessionRow, STARTUP, type TokensProbe, type TokenTool, type ToolTokens, type UsageRow,
} from "./tokens-probe.ts";

export interface TokensHost {
  readonly host: string;
  readonly result?: TokensProbe;
  readonly error?: string;
}

export interface Sum {
  readonly name: string;
  /** What `name` is within: the provider of a model. */
  readonly of?: string;
  runs: number;
  calls: number;
  input: number;
  read: number;
  write: number;
  output: number;
  usd: number;
  unpriced: number;
  shortRuns: number;
  shortUsd: number;
  starts: number[];
  later: number;
  laterRead: number;
}

export interface Finding {
  readonly title: string;
  /** What it would save over the period at list price, or, with `cost`, what it costs now. */
  readonly usd: number;
  readonly cost?: boolean;
  readonly why: string;
  readonly change: string;
}

export interface TokensReport {
  readonly at: number;
  readonly since: number;
  readonly days: number;
  readonly hosts: readonly { readonly host: string; readonly usd: number; readonly error?: string; readonly notes: readonly string[] }[];
  readonly usd: number;
  readonly calls: number;
  readonly unpriced: readonly string[];
  readonly models: readonly Sum[];
  readonly roles: readonly Sum[];
  readonly projects: readonly Sum[];
  readonly tools: Readonly<Partial<Record<TokenTool, ToolTokens>>>;
  readonly sessions: readonly (SessionRow & { readonly host: string })[];
  readonly repeated: readonly (RepeatedPrompt & { readonly host: string })[];
  readonly findings: readonly Finding[];
}

export const TOOL_NAMES: Readonly<Record<TokenTool, string>> = { claude: "Claude Code", codex: "Codex", opencode: "opencode" };
export const TOOLS: readonly TokenTool[] = ["claude", "codex", "opencode"];

export const promptTokens = (s: Sum): number => s.input + s.read + s.write;
/** The share of the prompt that came back from the cache. */
export const cached = (s: Sum): number => (promptTokens(s) === 0 ? 0 : s.read / promptTokens(s));

export function median(xs: readonly number[]): number {
  return xs.toSorted((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
}

function sumBy(rows: readonly UsageRow[], key: (r: UsageRow) => { name: string; of?: string }): Sum[] {
  const out = new Map<string, Sum>();
  for (const r of rows) {
    const k = key(r);
    const id = `${k.of ?? ""}\0${k.name}`;
    const s = out.get(id) ?? { ...k, runs: 0, calls: 0, input: 0, read: 0, write: 0, output: 0, usd: 0, unpriced: 0, shortRuns: 0, shortUsd: 0, starts: [], later: 0, laterRead: 0 };
    out.set(id, s);
    for (const f of ["runs", "calls", "input", "read", "write", "output", "usd", "unpriced", "shortRuns", "shortUsd", "later", "laterRead"] as const) s[f] += r[f];
    s.starts.push(...r.starts);
  }
  return [...out.values()].sort((a, b) => b.usd - a.usd || b.calls - a.calls);
}

function addTools(all: readonly ToolTokens[]): ToolTokens {
  const out: ToolTokens = {
    bands: [...BANDS, 0].map(() => ({ calls: 0, usd: 0 })), compactPre: [], compactPost: [],
    rewrites: { idle: { calls: 0, usd: 0, tokens: 0 }, model: { calls: 0, usd: 0, tokens: 0 }, changed: { calls: 0, usd: 0, tokens: 0 } },
    whatIf: LIMITS.map(() => ({ usd: 0, compactions: 0 })), longCache: {}, content: {}, promptUsd: 0,
  };
  for (const t of all) {
    out.promptUsd += t.promptUsd;
    out.compactPre.push(...t.compactPre);
    out.compactPost.push(...t.compactPost);
    t.bands.forEach((b, i) => {
      const o = out.bands[i];
      if (o !== undefined) [o.calls, o.usd] = [o.calls + b.calls, o.usd + b.usd];
    });
    t.whatIf.forEach((w, i) => {
      const o = out.whatIf[i];
      if (o !== undefined) [o.compactions, o.usd] = [o.compactions + w.compactions, o.usd + w.usd];
    });
    for (const k of ["idle", "model", "changed"] as const) {
      const [o, b] = [out.rewrites[k], t.rewrites[k]];
      o.calls += b.calls;
      o.usd += b.usd;
      o.tokens += b.tokens;
    }
    for (const [k, l] of Object.entries(t.longCache)) {
      const o = (out.longCache[k] ??= { savedUsd: 0, extraUsd: 0 });
      o.savedUsd += l.savedUsd;
      o.extraUsd += l.extraUsd;
    }
    for (const [k, c] of Object.entries(t.content)) {
      const o = (out.content[k] ??= { items: 0, tokens: 0, usd: 0 });
      o.items += c.items;
      o.tokens += c.tokens;
      o.usd += c.usd;
    }
  }
  return out;
}

export interface ContentLine {
  readonly name: string;
  readonly usd: number;
}

/** What a tool's prompt money went on, largest first: what was in them, and the cache re-buys. The rest, which the log
 * does not explain, is a line too, so the lines add up to `promptUsd` (or say they overshoot it). */
export function contentLines(t: ToolTokens, max = 12): ContentLine[] {
  const lines: ContentLine[] = Object.entries(t.content).map(([name, c]) => ({ name, usd: c.usd }));
  const again = t.rewrites.idle.usd + t.rewrites.model.usd + t.rewrites.changed.usd;
  if (again > 0) lines.push({ name: "sent again because the cache had lapsed", usd: again });
  lines.sort((a, b) => b.usd - a.usd);
  const top = lines.slice(0, max);
  const other = lines.slice(max).reduce((s, l) => s + l.usd, 0);
  if (other > 0) top.push({ name: "everything else named in the logs", usd: other });
  const rest = t.promptUsd - lines.reduce((s, l) => s + l.usd, 0);
  if (rest > t.promptUsd * 0.01) top.push({ name: "not explained by the logs", usd: rest });
  return top;
}

const usd = (x: number): string => `$${x >= 100 ? Math.round(x).toLocaleString("en-US") : x.toFixed(x >= 10 ? 0 : 2)}`;
const pct = (x: number): string => `${String(Math.round(x * 100))}%`;
const k = (x: number): string => (x >= 1e9 ? `${(x / 1e9).toFixed(1)}B` : x >= 1e6 ? `${(x / 1e6).toFixed(1)}M` : x >= 1e3 ? `${String(Math.round(x / 1e3))}k` : String(Math.round(x)));
export { k as tokens, pct, usd };

export function bandName(i: number): string {
  const [lo, hi] = [BANDS[i - 1], BANDS[i]];
  return lo === undefined ? `under ${k(hi ?? 0)}` : hi === undefined ? `over ${k(lo)}` : `${k(lo)} to ${k(hi)}`;
}

/** What a session carries before any work: its system prompt and tools, and what Claude Code adds at the start. */
function isOverhead(name: string): boolean {
  return name === STARTUP || /^added by Claude Code: (instructions|nested memory|skill listing|agent listing delta|deferred tools delta|mcp instructions delta)$/.test(name) || name === "instructions and environment";
}

function findings(r: Omit<TokensReport, "findings">, rows: readonly UsageRow[]): Finding[] {
  const out: Finding[] = [];
  const claude = r.tools.claude;
  if (claude !== undefined) {
    const sub = claude.longCache["subagents"];
    if (sub !== undefined) {
      out.push({
        title: "Give subagents the 1-hour cache", usd: sub.savedUsd - sub.extraUsd,
        why: `Subagents' prompts are cached for 5 minutes. A wait longer than that (a build, a test run) sends the whole prompt again at the write price: ${usd(sub.savedUsd)} here. One-hour writes would have cost ${usd(sub.extraUsd)} more.`,
        change: 'Set "subagentPromptCacheTtl": "1h" in ~/.claude/settings.json (Claude Code 2.1.242 or later).',
      });
    }
    const main = claude.longCache["main"];
    if (main !== undefined) {
      out.push({
        title: "Give main sessions the 1-hour cache", usd: main.savedUsd - main.extraUsd,
        why: `Some main sessions here cached for 5 minutes only, and waits of 5 to 60 minutes re-sent ${usd(main.savedUsd)} of prompt.`,
        change: 'Set "promptCacheTtl": "1h" in ~/.claude/settings.json (Claude Code 2.1.242 or later).',
      });
    }
    const best = claude.whatIf.reduce((a, w, i) => (w.usd > (claude.whatIf[a]?.usd ?? 0) ? i : a), 0);
    const w = claude.whatIf[best];
    if (w !== undefined) {
      const limit = LIMITS[best] ?? 0;
      out.push({
        title: `Compact at ${k(limit)} tokens`, usd: w.usd,
        why: `Compactions now start at a median of ${k(median(claude.compactPre))} and leave ${k(median(claude.compactPost))}. Every call re-reads the whole prompt. Compacting at ${k(limit)} would have meant ${String(Math.max(0, w.compactions))} more compactions, already paid for in this figure; what the model must then read again is not.`,
        change: `Set CLAUDE_CODE_AUTO_COMPACT_WINDOW near ${String(limit)} (compaction starts a little below it), and compare a day's work before keeping it.`,
      });
    }
    const lapsed = claude.rewrites.idle.usd - Object.values(claude.longCache).reduce((s, l) => s + l.savedUsd, 0);
    out.push({
      title: "Compact or finish before a long break", usd: lapsed,
      why: `Resuming a session after its cache has gone (over an hour) sends everything again at the write price.`,
      change: "Run /compact before leaving a big session, or start a new one from a short handoff.",
    });
  }
  for (const m of r.models) {
    const price = PRICES[m.name];
    const rate = m.later === 0 ? 1 : m.laterRead / m.later;
    if (price === undefined || rate >= 0.7) continue;
    const saved = ((0.85 * m.later - m.laterRead) * (price.input - price.read)) / 1e6;
    out.push({
      title: `Fix caching for ${m.name} (${m.of ?? "?"})`, usd: saved,
      why: `After a run's first call only ${pct(rate)} of its prompt came from the cache. This figure assumes the 85% that a stable prefix reaches.`,
      change: "Look for something that changes early in the prompt between calls (a date, a tool list, a reordered file), or calls spread over several accounts.",
    });
  }
  const over = TOOLS.flatMap((t) => Object.entries(r.tools[t]?.content ?? {})).filter(([n]) => isOverhead(n)).reduce((s, [, c]) => s + c.usd, 0);
  out.push({
    title: "Trim what every session starts with", usd: over, cost: true,
    why: "System prompt, tool definitions, instruction files, skill and agent listings: sent with every call of every session and subagent, used or not.",
    change: "Turn off plugins, MCP servers and skills a project does not use; shorten the instruction files.",
  });
  const outputs = TOOLS.flatMap((t) => Object.entries(r.tools[t]?.content ?? {})).filter(([n]) => n.startsWith("tool output: ")).sort((a, b) => b[1].usd - a[1].usd)[0];
  if (outputs !== undefined) {
    const [name, c] = outputs;
    out.push({
      title: `Shorten ${name.slice("tool output: ".length)} output`, usd: c.usd, cost: true,
      why: `${k(c.items)} results of ${k(c.tokens / Math.max(1, c.items))} tokens on average, each re-read by every later call until a compaction.`,
      change: "Filter at the source (tail, grep, --quiet), and write long logs to a file the agent can search.",
    });
  }
  const subs = rows.filter((x) => x.tool === "claude" && x.role !== "main" && x.model.includes("opus"));
  const opus = subs.reduce((s, x) => s + x.usd, 0);
  out.push({
    title: "Choose the model for each kind of subagent", usd: opus, cost: true,
    why: "This is what subagents on Opus cost. Sonnet's prices are half of Opus's, though it may need more calls for the same job.",
    change: 'Set model: sonnet on the agent types that search, run tests or edit to a plan (or CLAUDE_CODE_SUBAGENT_MODEL).',
  });
  const short = r.roles.filter((x) => x.name !== "main").reduce((s, x) => ({ n: s.n + x.shortRuns, usd: s.usd + x.shortUsd }), { n: 0, usd: 0 });
  out.push({
    title: "Do very small jobs without a subagent", usd: short.usd, cost: true,
    why: `${String(short.n)} subagents made 3 calls or fewer, so most of their cost was starting up.`,
    change: "Let the main session do lookups of a few calls itself, or give one subagent several.",
  });
  // Under half a percent is not worth anyone's attention.
  return out.filter((f) => f.usd >= Math.max(0.01, r.usd * 0.005)).sort((a, b) => Number(a.cost ?? false) - Number(b.cost ?? false) || b.usd - a.usd);
}

export function buildReport(hosts: readonly TokensHost[], since: number, at: number): TokensReport {
  const read = hosts.flatMap((h) => (h.result === undefined ? [] : [{ host: h.host, ...h.result }]));
  const rows = read.flatMap((p) => p.rows);
  const tools: Partial<Record<TokenTool, ToolTokens>> = {};
  for (const t of TOOLS) {
    const mine = read.flatMap((p) => p.tools[t] ?? []);
    if (mine.length > 0) tools[t] = addTools(mine);
  }
  const base: Omit<TokensReport, "findings"> = {
    at, since, days: (at - since) / 86_400_000,
    hosts: hosts.map((h) => ({
      host: h.host, usd: h.result?.rows.reduce((s, r) => s + r.usd, 0) ?? 0, ...(h.error === undefined ? {} : { error: h.error }), notes: h.result?.notes ?? [],
    })),
    usd: rows.reduce((s, r) => s + r.usd, 0),
    calls: rows.reduce((s, r) => s + r.calls, 0),
    unpriced: [...new Set(rows.filter((r) => r.unpriced > 0).map((r) => r.model))].sort(),
    models: sumBy(rows, (r) => ({ name: r.model, of: r.tool === "opencode" ? `opencode, ${r.provider}` : TOOL_NAMES[r.tool] })),
    roles: sumBy(rows, (r) => ({ name: r.role })),
    projects: sumBy(rows, (r) => ({ name: r.project })),
    tools,
    sessions: read.flatMap((p) => p.sessions.map((s) => ({ ...s, host: p.host }))).sort((a, b) => b.usd - a.usd).slice(0, 10),
    repeated: read.flatMap((p) => p.repeated.map((s) => ({ ...s, host: p.host }))).sort((a, b) => b.times * b.tokens - a.times * a.tokens).slice(0, 8),
  };
  return { ...base, findings: findings(base, rows) };
}

