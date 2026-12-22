import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { once, readTokensOutput, tokensArgs } from "./tokens-cmd.ts";
import { eachLine, LIMITS, priceOf, probe, projectOf, replay, STARTUP, type TokensProbe } from "./tokens-probe.ts";
import { renderBody, renderText } from "./tokens-render.ts";
import { buildReport, contentLines } from "./tokens.ts";

const T0 = Date.parse("2026-01-10T00:00:00Z");
const MIN = 60_000;
const OPUS = "claude-opus-5-5";
type Json = Record<string, unknown>;

const stamp = (at: number): string => new Date(at).toISOString();
const base = (at: number): Json => ({ timestamp: stamp(at), sessionId: "s1", cwd: "/home/alice/work/shop" });
interface Use { read?: number; write?: number; write1h?: number; input?: number; output?: number; model?: string }
function reply(id: string, at: number, u: Use, content: Json[] = [{ type: "text", text: "ok" }]): Json {
  const [write, write1h] = [u.write ?? 0, u.write1h ?? 0];
  return {
    ...base(at), type: "assistant",
    message: {
      id, model: u.model ?? OPUS, content,
      usage: {
        input_tokens: u.input ?? 0, cache_read_input_tokens: u.read ?? 0, cache_creation_input_tokens: write + write1h,
        cache_creation: { ephemeral_5m_input_tokens: write, ephemeral_1h_input_tokens: write1h }, output_tokens: u.output ?? 0,
      },
    },
  };
}
const user = (at: number, content: unknown, more: Json = {}): Json => ({ ...base(at), type: "user", message: { role: "user", content }, ...more });

async function read(files: Record<string, readonly Json[]>, since = T0 - MIN): Promise<TokensProbe> {
  const home = mkdtempSync(join(tmpdir(), "tokens-"));
  try {
    for (const [name, lines] of Object.entries(files)) {
      const f = join(home, name);
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(f, name.endsWith(".json") ? JSON.stringify(lines[0]) : lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
    }
    return await probe(since, home);
  } finally {
    rmSync(home, { recursive: true });
  }
}
const claude = (lines: readonly Json[], since?: number): Promise<TokensProbe> => read({ ".claude/projects/p/s1.jsonl": lines }, since);
const near = (a: number | undefined, b: number): void => {
  assert.ok(a !== undefined && Math.abs(a - b) < 1e-9, `${String(a)} is not ${String(b)}`);
};

test("a reply logged as several lines is one call, with its last output count", async () => {
  const p = await claude([user(T0, "hi"), reply("m1", T0, { write: 1e6, output: 10 }), reply("m1", T0 + 1, { write: 1e6, output: 1000 })]);
  assert.equal(p.rows.length, 1);
  assert.equal(p.rows[0]?.calls, 1);
  assert.equal(p.rows[0].output, 1000);
  near(p.rows[0].usd, 5 + 0.02);
  assert.equal(p.rows[0].project, "shop");
});

test("only calls within the period count, and a run from before it is not a short one", async () => {
  const p = await claude([reply("m1", T0 - 60 * MIN, { write: 5000 }), reply("m2", T0, { read: 5000 })]);
  assert.equal(p.rows[0]?.calls, 1);
  assert.equal(p.rows[0].read, 5000);
  assert.equal(p.rows[0].shortRuns, 0);
  assert.deepEqual(p.rows[0].starts, []);
});

test("a wait longer than the 5-minute cache is a re-buy, and what the 1-hour cache would have saved is net of its dearer writes", async () => {
  const p = await read({
    ".claude/projects/p/s1/subagents/agent-1.meta.json": [{ agentType: "tester" }],
    ".claude/projects/p/s1/subagents/agent-1.jsonl": [reply("m1", T0, { write: 100_000 }), reply("m2", T0 + 10 * MIN, { write: 100_000 }), reply("m3", T0 + 11 * MIN, { read: 100_000 })],
  });
  assert.equal(p.rows[0]?.role, "tester");
  const t = p.tools.claude;
  assert.equal(t?.rewrites.idle.calls, 1);
  near(t.rewrites.idle.usd, 0.1 * (5 - 0.2));
  near(t.longCache["subagents"]?.savedUsd, 0.1 * (5 - 0.2));
  near(t.longCache["subagents"]?.extraUsd, 0.1 * (8 - 5));
});

test("within the cache's life a lost prefix is put down to the prompt, or to a change of model", async () => {
  const p = await claude([
    reply("m1", T0, { write1h: 100_000 }), reply("m2", T0 + 30 * MIN, { write1h: 100_000 }), reply("m3", T0 + 31 * MIN, { write1h: 100_000, model: "claude-sonnet-5-5" }),
    reply("m4", T0 + 120 * MIN, { write1h: 100_000, model: "claude-sonnet-5-5" }),
  ]);
  const r = p.tools.claude?.rewrites;
  assert.deepEqual([r?.changed.calls, r?.model.calls, r?.idle.calls], [1, 1, 1]);
  assert.deepEqual(p.tools.claude?.longCache, {});
});

test("tool output is charged once when written and again by every later call, until a compaction", async () => {
  const text = "x".repeat(23_000);
  const p = await claude([
    reply("m1", T0, { write: 50_000 }, [{ type: "tool_use", id: "t1", name: "Bash", input: {} }]),
    user(T0 + 1, [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text }, { type: "image", source: { data: text } }] }]),
    reply("m2", T0 + 2, { read: 50_000, write: 10_000 }), reply("m3", T0 + 3, { read: 60_000 }), reply("m4", T0 + 4, { read: 60_000 }),
    { ...base(T0 + 5), type: "system", subtype: "compact_boundary", compactMetadata: { trigger: "auto", preTokens: 61_000 } },
    user(T0 + 5, "summary", { isCompactSummary: true }),
    reply("m5", T0 + 6, { read: 50_000 }),
  ]);
  const t = p.tools.claude;
  const bash = t?.content["tool output: Bash"];
  assert.equal(bash?.items, 1);
  near(bash.tokens, 10_000);
  near(bash.usd, 0.01 * (5 + 2 * 0.2));
  near(t?.content[STARTUP]?.usd, 0.05 * (5 + 4 * 0.2));
  assert.deepEqual([t?.compactPre, t?.compactPost], [[61_000], [50_000]]);
});

test("Codex: cached tokens are part of its input count, and a subagent's session is one", async () => {
  const usage = { input_tokens: 10_000, cached_input_tokens: 8000, cache_write_input_tokens: 0, output_tokens: 100 };
  const rec = (id: string): Json => ({ timestamp: stamp(T0), type: "token_usage_record", payload: { response_id: id, model: "gpt-6.3-astra", usage } });
  const p = await read({
    ".codex/sessions/2026/01/10/a.jsonl": [
      { timestamp: stamp(T0), type: "session_meta", payload: { id: "c1", cwd: "/w/shop/.claude/worktrees/fix-1", source: { subagent: { other: "review" } } } }, rec("r1"), rec("r1"), rec("r2"),
    ],
    ".codex/sessions/2026/01/10/old.jsonl": [
      { timestamp: stamp(T0), type: "session_meta", payload: { id: "c0", cwd: "/w/shop" } }, { timestamp: stamp(T0), type: "event_msg", payload: { type: "token_count", info: {} } },
    ],
  });
  const row = p.rows[0];
  assert.deepEqual([row?.calls, row?.input, row?.read, row?.role, row?.project], [2, 4000, 16_000, "subagent", "shop"]);
  near(row?.usd, 2 * (0.002 * 8 + 0.008 * 0.4 + 0.0001 * 40));
  assert.deepEqual(p.notes, ["1 Codex session from an older Codex, not counted"]);
});

test("opencode: its own recorded cost is used, and a model without a price is counted without one", async () => {
  const home = mkdtempSync(join(tmpdir(), "tokens-"));
  try {
    const dir = join(home, ".local/share/opencode");
    mkdirSync(dir, { recursive: true });
    const db = new DatabaseSync(join(dir, "opencode.db"));
    db.exec("CREATE TABLE session(id,parent_id,directory,agent,time_updated); CREATE TABLE message(id,session_id,time_created,data); CREATE TABLE part(id,message_id,session_id,data)");
    db.prepare("INSERT INTO session VALUES('o1','o0','/w/shop','explore',?)").run(T0);
    const add = (id: string, cost: number): unknown => db.prepare("INSERT INTO message VALUES(?,'o1',?,?)").run(id, T0, JSON.stringify({
      role: "assistant", modelID: "glm-x", providerID: "go", cost, time: { created: T0 }, tokens: { input: 100, output: 5, reasoning: 5, cache: { read: 50, write: 0 } },
    }));
    add("m1", 0.5);
    add("m2", 0);
    db.close();
    const p = await probe(T0 - MIN, home);
    assert.deepEqual(p.notes, []);
    const r = p.rows[0];
    assert.deepEqual([r?.calls, r?.usd, r?.unpriced, r?.output, r?.role], [2, 0.5, 1, 20, "explore"]);
  } finally {
    rmSync(home, { recursive: true });
  }
});

test("a prompt over a model's threshold is priced at its long rates, whole", () => {
  assert.equal(priceOf("gpt-6.3-astra", 272_000)?.input, 8);
  assert.equal(priceOf("gpt-6.3-astra", 272_001)?.input, 16);
  assert.equal(priceOf("nobody-knows", 1), undefined);
});

test("the replay saves on what grows past the limit, and changes nothing for a run that never does", () => {
  const price = priceOf(OPUS, 0);
  assert.ok(price !== undefined);
  const grow = (n: number): { prompt: number; price: typeof price; compacted: boolean }[] => Array.from({ length: n }, (_, i) => ({ prompt: 20_000 + i * 1000, price, compacted: false }));
  assert.deepEqual(replay(grow(100), 150_000, 0.4), { usd: 0, compactions: 0 });
  const long = replay(grow(900), 200_000, 0.4);
  assert.ok(long.usd > 0 && long.compactions > 1);
  // The real run compacted at the same size: nothing to gain, and no compaction more or less.
  const same = grow(200).map((s, i) => (i < 150 ? s : { ...s, prompt: 60_000 + i, compacted: i === 150 }));
  assert.deepEqual(replay(same, 300_000, 0.4), { usd: 0, compactions: 0 });
});

test("lines are found across the pieces a file is read in, and the last needs no newline", () => {
  const dir = mkdtempSync(join(tmpdir(), "tokens-"));
  try {
    const f = join(dir, "x");
    const long = `yes ${"é".repeat(5 << 20)}`;
    writeFileSync(f, `no\n${long}\nno\nyes end`);
    const got: string[] = [];
    eachLine(f, ["yes"], (l) => got.push(l));
    assert.deepEqual(got.map((l) => l.length), [long.length, 7]);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("the report adds hosts up, ranks what to change, and keeps prompt text out", async () => {
  const secret = "the launch code is swordfish ".repeat(20);
  const lines = (n: number): Json[] => [user(T0, secret), user(T0, secret), user(T0, secret), ...Array.from({ length: n }, (_, i) => reply(`m${String(i)}`, T0 + i * 10 * MIN, { write: 200_000 }))];
  const p = await read({ ".claude/projects/p/s1/subagents/agent-1.jsonl": lines(8) });
  assert.equal(p.repeated[0]?.times, 3);
  assert.ok(!JSON.stringify(p).includes("swordfish"));
  const r = buildReport([{ host: "hub", result: p }, { host: "box1", result: { ...p, machineId: "other" } }, { host: "box2", error: "unreachable: no route" }], T0 - MIN, T0 + 86_400_000);
  near(r.usd, 2 * (p.rows[0]?.usd ?? 0));
  assert.equal(r.findings[0]?.title, "Give subagents the 1-hour cache");
  near(r.findings[0].usd, 2 * 7 * 0.2 * (5 - 0.2) - 2 * 0.2 * 3);
  const text = renderText(r);
  assert.match(text, /2 of 3 hosts read/);
  assert.match(text, /box2: unreachable: no route/);
  // The panel's rule: a chart and a table never share a section.
  for (const s of renderBody(r).value.split("<section>")) assert.ok(!(s.includes('class="plot"') && s.includes("<table")));
});

test("the content lines account for the whole prompt cost", async () => {
  const p = await claude([reply("m1", T0, { write: 50_000 }), reply("m2", T0 + 1, { read: 50_000, write: 50_000 })]);
  const t = p.tools.claude;
  assert.ok(t !== undefined);
  near(contentLines(t).reduce((s, l) => s + l.usd, 0), t.promptUsd);
});

test("arguments, projects, and a host listed twice", () => {
  assert.deepEqual(tokensArgs(["--days", "7", "--json", "--here"]), { days: 7, here: true, rest: ["--json"] });
  for (const bad of [["--days"], ["--days", "0"], ["--days=x"]]) assert.ok(tokensArgs(bad) instanceof Error);
  assert.equal(projectOf("C:\\Users\\alice\\src\\shop\\"), "shop");
  const probeOf = (id: string): TokensProbe => ({ machineId: id, hostname: "h", since: 0, rows: [], tools: {}, sessions: [], repeated: [], notes: [] });
  assert.deepEqual(once([{ host: "a", result: probeOf("1") }, { host: "hub", result: probeOf("1") }, { host: "b", error: "x" }]).map((h) => h.host), ["hub", "b"]);
  assert.match(readTokensOutput("b", { code: null, stdout: "", stderr: "", timedOut: true }).error ?? "", /fewer --days/);
  assert.equal(LIMITS.length, 4);
});
