// `ai-usage tokens`' per-host reader. Like probe.ts it is piped over ssh to `node --input-type=module-typescript -`, so
// it imports node builtins only. It reads the logs the agents already keep on that host (Claude Code transcripts, Codex
// sessions, opencode's database) and prints totals as JSON.
//
// No text leaves the host: prompts, replies and tool output are only measured. What is printed is counts, sizes, prices,
// project folder names, model names, tool names and session ids.
//
// Money is the vendor's API list price (PRICES). On a subscription nobody is billed that; it is the common scale that
// makes a cached token, a fresh one and an output token comparable, which a plain token count does not.

import { createHash } from "node:crypto";
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { basename, join } from "node:path";

export type TokenTool = "claude" | "codex" | "opencode";

/** USD per million tokens. `over`: a prompt longer than `at` tokens is billed at these rates instead, whole. */
export interface Price {
  readonly input: number;
  readonly read: number;
  readonly write: number;
  readonly write1h: number;
  readonly output: number;
  readonly over?: { readonly at: number; readonly price: Price };
}

const p = (input: number, read: number, write: number, write1h: number, output: number): Price => ({ input, read, write, write1h, output });
const OPUS = p(4, 0.2, 5, 8, 20);
const SONNET = p(2, 0.1, 2.5, 4, 10);
const ASTRA: Price = { ...p(8, 0.4, 10, 20, 40), over: { at: 272_000, price: p(16, 0.8, 20, 40, 60) } };

/** List prices read 2026-12-22 from platform.claude.com/docs/en/about-claude/pricing and
 * developers.openai.com/api/docs/pricing. A model that is not here is counted but has no price, and is reported so. */
export const PRICES: Readonly<Record<string, Price>> = {
  "claude-opus-5-6": OPUS,
  "claude-opus-5-5": OPUS,
  "claude-opus-4-8": p(5, 0.5, 6.25, 10, 25),
  "claude-sonnet-5-6": SONNET,
  "claude-sonnet-5-5": SONNET,
  "claude-fable-5-2": p(8, 0.2, 10, 16, 40),
  "claude-haiku-5-5": { ...p(0.1, 0.01, 0.125, 0.2, 0.5), over: { at: 100_000, price: p(0.5, 0.05, 0.625, 1, 2.5) } },
  "gpt-6.3-astra": ASTRA,
  "gpt-6.2-astra": ASTRA,
};

/** One model call. `input` is the fresh part only: the prompt is input + read + write + write1h. */
export interface Call {
  readonly at: number;
  readonly provider: string;
  readonly model: string;
  readonly input: number;
  readonly read: number;
  readonly write: number;
  readonly write1h: number;
  readonly output: number;
  /** What the tool itself recorded the call cost, when it did. */
  readonly usd?: number;
}

export const promptOf = (c: Call): number => c.input + c.read + c.write + c.write1h;

export function priceOf(model: string, prompt: number): Price | undefined {
  const base = PRICES[model];
  return base?.over !== undefined && prompt > base.over.at ? base.over.price : base;
}

export interface UsageRow {
  readonly tool: TokenTool;
  readonly provider: string;
  readonly model: string;
  readonly project: string;
  /** "main", or the subagent's type. */
  readonly role: string;
  runs: number;
  calls: number;
  input: number;
  read: number;
  write: number;
  output: number;
  usd: number;
  /** Calls to a model with no price: counted in the tokens, not in `usd`. */
  unpriced: number;
  /** Runs of at most SHORT_RUN calls, and what they cost: their start-up is most of the bill. */
  shortRuns: number;
  shortUsd: number;
  /** The prompt size of each run's first call. */
  starts: number[];
  /** What later calls sent, and how much of it came from the cache: a first call has nothing cached to find. */
  later: number;
  laterRead: number;
}

export interface Bucket {
  calls: number;
  usd: number;
}

export interface WhatIf {
  usd: number;
  compactions: number;
}

export type RewriteCause = "idle" | "model" | "changed";

/** Had every 5-minute cache write been a 1-hour one: the waits it would have covered, less its dearer writes. */
export interface LongCache {
  savedUsd: number;
  extraUsd: number;
}

export interface ContentRow {
  items: number;
  tokens: number;
  usd: number;
}

export interface SessionRow {
  readonly tool: TokenTool;
  readonly project: string;
  readonly session: string;
  readonly role: string;
  readonly at: number;
  readonly usd: number;
  readonly calls: number;
  readonly peak: number;
  readonly compactions: number;
}

export interface ToolTokens {
  /** Spend by how big the prompt was: under each of BANDS, then over the last. */
  bands: Bucket[];
  /** Prompt sizes just before and just after each compaction. */
  compactPre: number[];
  compactPost: number[];
  /** Prompt already cached once and paid for again, by why. */
  rewrites: Record<RewriteCause, Bucket & { tokens: number }>;
  /** Saved (or lost, negative) by compacting at each of LIMITS, and how many more compactions that is. */
  whatIf: WhatIf[];
  /** By role: "main" or "subagents". */
  longCache: Record<string, LongCache>;
  /** What the prompts were made of, by what it cost to send it again on every call. */
  content: Record<string, ContentRow>;
  /** What the prompts (everything but output) cost. */
  promptUsd: number;
}

export interface RepeatedPrompt {
  readonly hash: string;
  readonly tool: TokenTool;
  readonly project: string;
  /** One place to read it: that session has it. */
  readonly session: string;
  times: number;
  readonly tokens: number;
}

export interface TokensProbe {
  readonly machineId: string;
  readonly hostname: string;
  readonly since: number;
  readonly rows: UsageRow[];
  readonly tools: Partial<Record<TokenTool, ToolTokens>>;
  readonly sessions: SessionRow[];
  readonly repeated: RepeatedPrompt[];
  readonly notes: string[];
}

export const BANDS = [50_000, 100_000, 200_000, 300_000] as const;
export const LIMITS = [150_000, 200_000, 250_000, 300_000] as const;
export const SHORT_RUN = 3;
/** The summary a compaction writes, and the share of the prompt it leaves when this host has too few to measure. */
const SUMMARY_OUT = 5_000;
const KEPT_SHARE = 0.4;
/** Characters per token, to share a known total out by size. Claude's was measured: how much the prompt grew against the
 * text added, over 11,000 calls (quartiles 2.2 to 2.5). */
const CHARS: Readonly<Record<TokenTool, number>> = { claude: 2.3, codex: 3.5, opencode: 3.5 };
const TOP = 12;

export const STARTUP = "start-up: system prompt, tools, inherited context";
export const REPLIES = "the model's own replies and tool calls";
export const KEPT_ROW = "kept by compaction";

function newTool(): ToolTokens {
  const none = (): Bucket & { tokens: number } => ({ calls: 0, usd: 0, tokens: 0 });
  return {
    bands: [...BANDS, 0].map(() => ({ calls: 0, usd: 0 })),
    compactPre: [], compactPost: [],
    rewrites: { idle: none(), model: none(), changed: none() },
    whatIf: [], longCache: {},
    content: {}, promptUsd: 0,
  };
}

interface Item {
  readonly what: string;
  readonly tokens: number;
  /** The run's read-price sum when the item was first sent; undefined until then. */
  from?: number;
}

/** What the compaction replay needs of a call. A call that missed the cache is priced as if it had not, so that what
 * the replay saves comes on top of what better caching would (LongCache), and the two can be added. */
interface Step {
  readonly prompt: number;
  readonly price: Price;
  readonly compacted: boolean;
}

/** Everything read so far on this host. */
export class Totals {
  readonly since: number;
  readonly rows = new Map<string, UsageRow>();
  readonly tools: Partial<Record<TokenTool, ToolTokens>> = {};
  readonly seen = new Set<string>();
  readonly sessions: SessionRow[] = [];
  readonly prompts = new Map<string, RepeatedPrompt>();
  readonly traces: { readonly tool: TokenTool; readonly steps: readonly Step[] }[] = [];
  constructor(since: number) {
    this.since = since;
  }
  tool(t: TokenTool): ToolTokens {
    return (this.tools[t] ??= newTool());
  }
}

/** One conversation (a session, or one subagent's run), fed in the order it happened. */
export class Run {
  private readonly t: Totals;
  private readonly tool: TokenTool;
  private readonly session: string;
  project: string;
  role: string;
  private readonly tt: ToolTokens;
  private items: Item[] = [];
  /** Σ over calls of the price of re-reading one token. */
  private readSum = 0;
  private last: Call | undefined;
  private compacted = false;
  private started = false;
  private calls = 0;
  private usd = 0;
  private peak = 0;
  private compactions = 0;
  private first = 0;
  /** The run began within the period, so its calls are all counted. */
  private whole = false;
  private readonly steps: Step[] = [];
  private readonly mine = new Map<UsageRow, number>();

  constructor(t: Totals, tool: TokenTool, session: string, project: string, role: string) {
    this.t = t;
    this.tool = tool;
    this.session = session;
    this.project = project;
    this.role = role;
    this.tt = t.tool(tool);
  }

  /** Something that joins the conversation and is sent with every later call until a compaction. */
  add(what: string, chars: number): void {
    this.addTokens(what, chars / CHARS[this.tool]);
  }

  addTokens(what: string, tokens: number): void {
    if (tokens > 0) this.items.push({ what, tokens });
  }

  prompt(text: string, at: number): void {
    this.add("your prompts", text.length);
    const norm = text.trim().replace(/\s+/g, " ");
    if (at < this.t.since || norm.length < 200) return;
    const hash = createHash("sha256").update(norm).digest("hex").slice(0, 12);
    const had = this.t.prompts.get(hash);
    if (had !== undefined) had.times += 1;
    else this.t.prompts.set(hash, { hash, tool: this.tool, project: this.project, session: this.session, times: 1, tokens: Math.round(norm.length / CHARS[this.tool]) });
  }

  private settle(i: Item): void {
    if (i.from === undefined) return;
    const usd = (i.tokens * (this.readSum - i.from)) / 1e6;
    if (usd > 0) this.content(i.what, 0, 0, usd);
  }

  private content(what: string, items: number, tokens: number, usd: number): void {
    const row = (this.tt.content[what] ??= { items: 0, tokens: 0, usd: 0 });
    row.items += items;
    row.tokens += tokens;
    row.usd += usd;
  }

  compact(at: number, pre?: number): void {
    // The start-up part survives a compaction; what else survives shows up as KEPT_ROW at the next call.
    for (const i of this.items) if (i.what !== STARTUP) this.settle(i);
    this.items = this.items.filter((i) => i.what === STARTUP);
    this.compacted = true;
    if (at < this.t.since) return;
    this.compactions += 1;
    this.tt.compactPre.push(pre ?? (this.last === undefined ? 0 : promptOf(this.last)));
  }

  call(c: Call): void {
    const prompt = promptOf(c);
    const price = priceOf(c.model, prompt);
    const counted = c.at >= this.t.since;
    const est = this.items.reduce((s, i) => s + i.tokens, 0);
    if (!this.started) this.items.push({ what: STARTUP, tokens: Math.max(0, prompt - est) });
    else if (this.compacted && prompt > est) this.items.push({ what: KEPT_ROW, tokens: prompt - est });

    if (counted) {
      this.count(c, prompt, price);
      if (price !== undefined) {
        const covered = this.started && !this.compacted ? this.rewrite(c, price) : 0;
        // Every 5-minute write would have cost more as a 1-hour one, but for what need not have been written again.
        if (c.write > 0) this.longCache().extraUsd += (Math.max(0, c.write - covered) * (price.write1h - price.write)) / 1e6;
        this.steps.push({ prompt, price, compacted: this.compacted });
      }
      if (this.compacted) this.tt.compactPost.push(prompt);
    }
    // New items are written to the cache (or sent fresh) now and re-read by every later call.
    const first = price === undefined ? 0 : paidFor(c, price);
    if (counted && price !== undefined) this.readSum += price.read;
    for (const i of this.items) {
      if (i.from !== undefined) continue;
      if (counted) this.content(i.what, 1, i.tokens, (i.tokens * first) / 1e6);
      i.from = this.readSum;
    }
    this.last = c;
    this.started = true;
    this.compacted = false;
  }

  /** A later record of the same call with more output. */
  moreOutput(model: string, tokens: number, prompt: number, at: number): void {
    if (at < this.t.since || tokens <= 0) return;
    const usd = (tokens * (priceOf(model, prompt)?.output ?? 0)) / 1e6;
    for (const r of this.mine.keys()) {
      if (r.model !== model) continue;
      r.output += tokens;
      r.usd += usd;
      this.mine.set(r, (this.mine.get(r) ?? 0) + usd);
      this.usd += usd;
      const band = this.tt.bands[bandOf(prompt)];
      if (band !== undefined) band.usd += usd;
      return;
    }
  }

  private count(c: Call, prompt: number, price: Price | undefined): void {
    const key = [this.tool, c.provider, c.model, this.project, this.role].join("\0");
    let r = this.t.rows.get(key);
    if (r === undefined) {
      r = { tool: this.tool, provider: c.provider, model: c.model, project: this.project, role: this.role, runs: 0, calls: 0, input: 0, read: 0, write: 0, output: 0, usd: 0, unpriced: 0, shortRuns: 0, shortUsd: 0, starts: [], later: 0, laterRead: 0 };
      this.t.rows.set(key, r);
    }
    const listed = price === undefined ? undefined
      : { prompt: (c.input * price.input + c.read * price.read + c.write * price.write + c.write1h * price.write1h) / 1e6, output: (c.output * price.output) / 1e6 };
    const usd = c.usd ?? (listed === undefined ? 0 : listed.prompt + listed.output);
    r.calls += 1;
    r.input += c.input;
    r.read += c.read;
    r.write += c.write + c.write1h;
    r.output += c.output;
    r.usd += usd;
    if (c.usd === undefined && price === undefined) r.unpriced += 1;
    if (!this.started) {
      r.starts.push(prompt);
      this.whole = true;
    } else {
      r.later += prompt;
      r.laterRead += c.read;
    }
    this.mine.set(r, (this.mine.get(r) ?? 0) + usd);
    this.tt.promptUsd += listed?.prompt ?? 0;
    const band = this.tt.bands[bandOf(prompt)];
    if (band !== undefined) {
      band.calls += 1;
      band.usd += usd;
    }
    if (this.calls === 0) this.first = c.at;
    this.calls += 1;
    this.usd += usd;
    this.peak = Math.max(this.peak, prompt);
  }

  private longCache(): LongCache {
    return (this.tt.longCache[this.role === "main" ? "main" : "subagents"] ??= { savedUsd: 0, extraUsd: 0 });
  }

  /** The prompt of the last call should come back from the cache; what does not is paid for again. Returns
   * how much of that a 1-hour cache would have kept. */
  private rewrite(c: Call, price: Price): number {
    const prev = this.last;
    if (prev === undefined) return 0;
    const had = Math.min(promptOf(prev), promptOf(c));
    const lost = had - c.read;
    if (had < 20_000 || lost < had / 2) return 0;
    const gap = c.at - prev.at;
    const cause: RewriteCause = prev.model !== c.model ? "model" : gap > (prev.write1h > 0 || c.write1h > 0 ? 3_600_000 : 300_000) ? "idle" : "changed";
    const b = this.tt.rewrites[cause];
    b.calls += 1;
    b.tokens += lost;
    b.usd += (lost * (paidFor(c, price) - price.read)) / 1e6;
    if (cause !== "idle" || c.write === 0 || c.write1h > 0 || gap > 3_600_000) return 0;
    this.longCache().savedUsd += (lost * (price.write - price.read)) / 1e6;
    return lost;
  }

  end(): void {
    for (const i of this.items) this.settle(i);
    if (this.calls === 0) return;
    this.t.traces.push({ tool: this.tool, steps: this.steps });
    for (const [r, usd] of this.mine) {
      r.runs += 1;
      if (this.whole && this.calls <= SHORT_RUN) {
        r.shortRuns += 1;
        r.shortUsd += usd;
      }
    }
    this.t.sessions.push({ tool: this.tool, project: this.project, session: this.session, role: this.role, at: this.first, usd: this.usd, calls: this.calls, peak: this.peak, compactions: this.compactions });
  }
}

/** What a token that was not in the cache costs this call. */
function paidFor(c: Call, price: Price): number {
  return c.write1h > 0 ? price.write1h : c.write > 0 ? price.write : price.input;
}

/** Replays a run as if it had compacted at `limit`: each later call sends that much less, and each compaction costs a
 * read of the whole prompt, a summary, and writing what it keeps. What the model then has to read again is not known,
 * so not in here. */
export function replay(steps: readonly Step[], limit: number, keptShare: number): WhatIf {
  const out: WhatIf = { usd: 0, compactions: 0 };
  const start = steps[0]?.prompt ?? 0;
  const kept = (size: number): number => Math.min(size, Math.max(start, size * keptShare));
  const cost = (size: number, p: Price): number => (size * p.read + SUMMARY_OUT * p.output + kept(size) * p.write) / 1e6;
  let off = 0;
  let before = 0;
  for (const { prompt, price, compacted } of steps) {
    if (compacted && off !== 0) {
      // The real run compacted here; the replayed one had not grown to need it, and goes on from its own size.
      out.usd += cost(before, price);
      out.compactions -= 1;
      off = prompt - (before - off);
    }
    out.usd += (off * price.read) / 1e6;
    const size = prompt - off;
    if (size > limit && kept(size) < size * 0.8) {
      out.usd -= cost(size, price);
      out.compactions += 1;
      off = prompt - kept(size);
    }
    before = prompt;
  }
  return out;
}

function median(xs: readonly number[]): number {
  return xs.toSorted((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
}

export function bandOf(prompt: number): number {
  const i = BANDS.findIndex((b) => prompt < b);
  return i === -1 ? BANDS.length : i;
}

/** The project a folder belongs to: its name, or the repository's for an agent's worktree inside it. */
export function projectOf(cwd: string | undefined): string {
  if (cwd === undefined || cwd === "") return "?";
  const top = cwd.replace(/\\/g, "/").split("/.claude/worktrees/")[0] ?? cwd;
  return basename(top.replace(/\/+$/, "")) || "/";
}

// ------------------------------------------------------------------------------------------------ reading JSON

type J = Readonly<Record<string, unknown>>;
function isJ(v: unknown): v is J {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function o(v: J | undefined, k: string): J | undefined {
  const x = v?.[k];
  return isJ(x) ? x : undefined;
}
function s(v: J | undefined, k: string): string | undefined {
  const x = v?.[k];
  return typeof x === "string" ? x : undefined;
}
function n(v: J | undefined, k: string): number {
  const x = v?.[k];
  return typeof x === "number" && Number.isFinite(x) ? x : 0;
}
function list(v: unknown): J[] {
  return Array.isArray(v) ? v.filter(isJ) : [];
}
function parse(line: string): J | undefined {
  try {
    const v: unknown = JSON.parse(line);
    return isJ(v) ? v : undefined;
  } catch {
    return undefined;
  }
}
/** The characters of text in a message's content; pictures count as nothing (their size in the log is not theirs). */
export function textSize(v: unknown): number {
  if (typeof v === "string") return v.length;
  if (Array.isArray(v)) return v.reduce<number>((sum, x) => sum + textSize(x), 0);
  if (!isJ(v)) return 0;
  return textSize(v["text"]) + textSize(v["content"]);
}

/** The lines of a file that contain one of `needles`, a piece at a time: transcripts run to hundreds of megabytes. */
export function eachLine(file: string, needles: readonly string[], use: (line: string) => void): void {
  const fd = openSync(file, "r");
  try {
    const piece = Buffer.allocUnsafe(4 << 20);
    let rest: Buffer[] = [];
    const take = (b: Buffer): void => {
      if (needles.some((x) => b.includes(x))) use(b.toString("utf8"));
    };
    for (;;) {
      const got = readSync(fd, piece, 0, piece.length, null);
      if (got === 0) break;
      let from = 0;
      for (let nl = piece.indexOf(10); nl !== -1 && nl < got; nl = piece.indexOf(10, from)) {
        const part = piece.subarray(from, nl);
        take(rest.length === 0 ? part : Buffer.concat([...rest, part]));
        rest = [];
        from = nl + 1;
      }
      if (from < got) rest.push(Buffer.from(piece.subarray(from, got)));
    }
    if (rest.length > 0) take(Buffer.concat(rest));
  } finally {
    closeSync(fd);
  }
}

/** The .jsonl files under `root` written since `since`. */
function logs(root: string, since: number): string[] {
  let names: string[];
  try {
    names = readdirSync(root, { recursive: true, encoding: "utf8" });
  } catch {
    return [];
  }
  return names.filter((f) => f.endsWith(".jsonl")).map((f) => join(root, f)).filter((f) => {
    try {
      return statSync(f).mtimeMs >= since;
    } catch {
      return false;
    }
  }).sort();
}

// ------------------------------------------------------------------------------------------------ the three tools

const CLAUDE_NEEDLES = ['"type":"assistant"', '"type":"user"', '"type":"attachment"', '"compact_boundary"'];

function claudeRole(file: string): string {
  if (!file.replace(/\\/g, "/").includes("/subagents/")) return "main";
  try {
    return s(parse(readFileSync(file.replace(/\.jsonl$/, ".meta.json"), "utf8")), "agentType") ?? "subagent";
  } catch {
    return "subagent";
  }
}

export function readClaude(t: Totals, file: string, role = claudeRole(file)): void {
  let run: Run | undefined;
  const toolNames = new Map<string, string>();
  const outputs = new Map<string, number>();
  eachLine(file, CLAUDE_NEEDLES, (line) => {
    const d = parse(line);
    if (d === undefined) return;
    const at = Date.parse(s(d, "timestamp") ?? "");
    if (Number.isNaN(at)) return;
    run ??= new Run(t, "claude", s(d, "sessionId") ?? basename(file, ".jsonl"), projectOf(s(d, "cwd")), role);
    const type = s(d, "type");
    if (type === "system") {
      if (s(d, "subtype") === "compact_boundary") run.compact(at, n(o(d, "compactMetadata"), "preTokens") || undefined);
      return;
    }
    if (type === "attachment") {
      // `rendered` is what the model was sent; an attachment without it is a record for Claude Code itself.
      run.add(`added by Claude Code: ${(s(o(d, "attachment"), "type") ?? "other").replace(/_/g, " ")}`, textSize(d["rendered"]));
      return;
    }
    const m = o(d, "message");
    const content = m?.["content"];
    if (type === "user") {
      if (d["isCompactSummary"] === true) {
        run.add("compaction summaries", textSize(content));
        return;
      }
      const results = list(content).filter((x) => s(x, "type") === "tool_result");
      for (const x of results) run.add(`tool output: ${toolNames.get(s(x, "tool_use_id") ?? "") ?? "other"}`, textSize(x["content"]));
      if (results.length > 0) return;
      const text = typeof content === "string" ? content : list(content).map((x) => s(x, "text") ?? "").join("\n");
      if (d["isMeta"] === true || text.startsWith("<")) run.add("notices, skills and command output", text.length);
      else run.prompt(text, at);
      return;
    }
    if (type !== "assistant") return;
    const u = o(m, "usage");
    const id = s(m, "id");
    const model = s(m, "model");
    if (u === undefined || id === undefined || model === undefined || model === "<synthetic>") return;
    const made = o(u, "cache_creation");
    const write1h = n(made, "ephemeral_1h_input_tokens");
    const c: Call = { at, provider: "anthropic", model, input: n(u, "input_tokens"), read: n(u, "cache_read_input_tokens"), write: Math.max(0, n(u, "cache_creation_input_tokens") - write1h), write1h, output: n(u, "output_tokens") };
    if (promptOf(c) + c.output === 0) return;
    // One reply is logged as a line per content block, each repeating the usage of the whole reply.
    const had = outputs.get(id);
    if (had !== undefined) {
      run.moreOutput(model, c.output - had, promptOf(c), at);
      run.addTokens(REPLIES, c.output - had);
      outputs.set(id, Math.max(had, c.output));
    } else if (!t.seen.has(id)) {
      t.seen.add(id);
      outputs.set(id, c.output);
      run.call(c);
      run.addTokens(REPLIES, c.output);
    }
    for (const x of list(content)) if (s(x, "type") === "tool_use") toolNames.set(s(x, "id") ?? "", toolLabel(s(x, "name") ?? "other"));
  });
  run?.end();
}

/** An MCP tool as its server: a row for each of its tools would bury the rest. */
export function toolLabel(name: string): string {
  const mcp = /^mcp__(.+?)__/.exec(name);
  return mcp?.[1] === undefined ? name : `MCP ${mcp[1].replace(/^plugin_/, "")}`;
}

const CODEX_NEEDLES = ['"session_meta"', '"turn_context"', '"token_usage_record"', '"response_item"', '"compacted"', '"token_count"'];

/** False: the file has usage only in the older form, which cannot be told apart call by call. */
export function readCodex(t: Totals, file: string): boolean {
  let run: Run | undefined;
  let provider = "openai";
  const usage = { perCall: false, older: false };
  const toolNames = new Map<string, string>();
  eachLine(file, CODEX_NEEDLES, (line) => {
    const d = parse(line);
    const x = o(d, "payload");
    if (d === undefined || x === undefined) return;
    const at = Date.parse(s(d, "timestamp") ?? "");
    const type = s(d, "type");
    if (type === "session_meta") {
      const sub = o(x, "source")?.["subagent"];
      run ??= new Run(t, "codex", s(x, "id") ?? basename(file, ".jsonl"), projectOf(s(x, "cwd")), sub === undefined ? "main" : "subagent");
      provider = s(x, "model_provider") ?? provider;
      return;
    }
    if (run === undefined || Number.isNaN(at)) return;
    if (type === "token_usage_record") {
      const u = o(x, "usage");
      const id = s(x, "response_id");
      usage.perCall = true;
      if (id === undefined || t.seen.has(id)) return;
      t.seen.add(id);
      const cached = n(u, "cached_input_tokens");
      const write = n(u, "cache_write_input_tokens");
      run.call({ at, provider, model: s(x, "model") ?? "?", input: Math.max(0, n(u, "input_tokens") - cached - write), read: cached, write, write1h: 0, output: n(u, "output_tokens") });
    } else if (type === "compacted") {
      run.compact(at);
    } else if (type === "event_msg") {
      usage.older ||= s(x, "type") === "token_count" && isJ(x["info"]);
    } else if (type === "response_item") {
      const k = s(x, "type");
      if (k === "message") {
        const role = s(x, "role");
        if (role === "assistant") run.add(REPLIES, textSize(x["content"]));
        else if (role === "user") {
          const text = list(x["content"]).map((c) => s(c, "text") ?? "").join("\n");
          if (text.startsWith("<")) run.add("instructions and environment", text.length);
          else run.prompt(text, at);
        } else run.add("instructions and environment", textSize(x["content"]));
      } else if (k === "function_call" || k === "custom_tool_call") {
        toolNames.set(s(x, "call_id") ?? "", toolLabel(s(x, "name") ?? "other"));
        run.add(REPLIES, textSize(x["arguments"]) + textSize(x["input"]));
      } else if (k === "function_call_output" || k === "custom_tool_call_output") {
        run.add(`tool output: ${toolNames.get(s(x, "call_id") ?? "") ?? "other"}`, textSize(x["output"]));
      }
    }
  });
  run?.end();
  return usage.perCall || !usage.older;
}

export async function readOpencode(t: Totals, file: string): Promise<void> {
  // Loaded here, not at the top: a node without it still reads the other two.
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const sessions = db.prepare("SELECT id, parent_id, directory, agent FROM session WHERE time_updated >= ?").all(t.since);
    const messages = db.prepare("SELECT id, data FROM message WHERE session_id = ? ORDER BY time_created, id");
    const parts = db.prepare(`SELECT message_id, json_extract(data,'$.type') AS type, json_extract(data,'$.tool') AS tool,
      json_extract(data,'$.text') AS text, length(json_extract(data,'$.state.output')) AS out, length(json_extract(data,'$.state.input')) AS inp
      FROM part WHERE session_id = ? AND json_extract(data,'$.type') IN ('text','tool','compaction') ORDER BY id`);
    for (const ses of sessions) {
      const id = s(ses, "id") ?? "";
      const run = new Run(t, "opencode", id, projectOf(s(ses, "directory")), s(ses, "parent_id") === undefined ? "main" : s(ses, "agent") ?? "subagent");
      const of = Map.groupBy(parts.all(id), (x) => s(x, "message_id") ?? "");
      let last = 0;
      for (const row of messages.all(id)) {
        const m = parse(s(row, "data") ?? "");
        const mine = of.get(s(row, "id") ?? "") ?? [];
        const at = n(o(m, "time"), "created");
        if (s(m, "role") === "user") {
          if (mine.some((x) => s(x, "type") === "compaction")) run.compact(at);
          const text = mine.map((x) => s(x, "text") ?? "").join("\n");
          if (text !== "") run.prompt(text, at);
          continue;
        }
        const k = o(m, "tokens");
        const cost = n(m, "cost");
        const c: Call = {
          at, provider: s(m, "providerID") ?? "?", model: s(m, "modelID") ?? "?", input: n(k, "input"), read: n(o(k, "cache"), "read"), write: n(o(k, "cache"), "write"), write1h: 0,
          output: n(k, "output") + n(k, "reasoning"), ...(cost > 0 ? { usd: cost } : {}),
        };
        if (promptOf(c) > 0) {
          run.call(c);
          last = promptOf(c);
        }
        if (last === 0) continue;
        for (const x of mine) {
          if (s(x, "type") === "text") run.add(REPLIES, (s(x, "text") ?? "").length);
          else {
            run.add(REPLIES, n(x, "inp"));
            run.add(`tool output: ${toolLabel(s(x, "tool") ?? "other")}`, n(x, "out"));
          }
        }
      }
      run.end();
    }
  } finally {
    db.close();
  }
}

// ------------------------------------------------------------------------------------------------ the answer

export function result(t: Totals, machineId: string, notes: readonly string[]): TokensProbe {
  for (const { tool, steps } of t.traces) {
    const tt = t.tool(tool);
    const share = tt.compactPost.length >= 5 ? median(tt.compactPost) / median(tt.compactPre) : KEPT_SHARE;
    LIMITS.forEach((limit, k) => {
      const w = (tt.whatIf[k] ??= { usd: 0, compactions: 0 });
      const got = replay(steps, limit, share);
      w.usd += got.usd;
      w.compactions += got.compactions;
    });
  }
  return {
    machineId, hostname: hostname(), since: t.since, rows: [...t.rows.values()], tools: t.tools,
    sessions: t.sessions.toSorted((a, b) => b.usd - a.usd).slice(0, TOP),
    repeated: [...t.prompts.values()].filter((x) => x.times > 2).sort((a, b) => b.times * b.tokens - a.times * a.tokens).slice(0, TOP),
    notes: [...notes],
  };
}

function machineId(): string {
  try {
    return `${readFileSync("/etc/machine-id", "utf8").trim()}:${hostname()}`;
  } catch {
    return hostname();
  }
}

function reason(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export async function probe(since: number, home = homedir()): Promise<TokensProbe> {
  const t = new Totals(since);
  const notes: string[] = [];
  let unread = 0;
  let oldCodex = 0;
  for (const f of logs(join(home, ".claude", "projects"), since)) {
    try {
      readClaude(t, f);
    } catch {
      unread += 1;
    }
  }
  for (const f of logs(join(home, ".codex", "sessions"), since)) {
    try {
      if (!readCodex(t, f)) oldCodex += 1;
    } catch {
      unread += 1;
    }
  }
  const db = join(home, ".local", "share", "opencode", "opencode.db");
  try {
    if (statSync(db, { throwIfNoEntry: false }) !== undefined) await readOpencode(t, db);
  } catch (e) {
    notes.push(`opencode not read: ${reason(e)}`);
  }
  if (unread > 0) notes.push(`${String(unread)} log file${unread === 1 ? "" : "s"} could not be read`);
  if (oldCodex > 0) notes.push(`${String(oldCodex)} Codex session${oldCodex === 1 ? "" : "s"} from an older Codex, not counted`);
  return result(t, machineId(), notes);
}

const env = process.env["AI_TOKENS_SINCE"];
if (env !== undefined) process.stdout.write(`${JSON.stringify(await probe(Number(env)))}\n`);
