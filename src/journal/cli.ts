// journal: the agent's running record of the user's messages and what came of each, and the panel that shows it.

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { dateClock } from "../lib/formats.ts";
import { isRecord, parseJson } from "../lib/json.ts";
import {
  appendEntry, type Entry, type Format, isStatus, journalDir, newId, projectOf, readJournal, STATUSES, targetTurn,
  thisHost, titleOf, writeReports,
} from "./store.ts";

export const USAGE = `journal — a running record of what the user asked and what the agent did about it, one folder per project

  journal add --message <text|-> [--title T] [--summary S] [--status S] [--link URL]...
                                  open a turn with the user's message (verbatim; - reads stdin)
  journal summary <text|-> [--status S] [--turn ID] [--link URL]...
                                  what was done about a turn and where it stands (default status: done)
  journal update <text|-> [--status S] [--turn ID] [--link URL]...
                                  a progress note on a running turn
  journal list [--json] [-n N]    the turns, newest first
  journal path                    the folder (entries.jsonl, journal.md, journal.html)
  journal render                  rewrite journal.md / journal.html from entries.jsonl
  journal hook                    a Claude Code UserPromptSubmit hook: records each message the user sends
  journal view [--watch [s]] [--pin | --status] [--no-panel] [--json]
                                  the panel: latest updates, every turn to jump to, each turn's detail

  --status: ${STATUSES.join(" | ")}
  --turn: a turn's id (journal list shows them); default the newest turn of this session, else the newest
  --project P / --dir D: which journal (default: this checkout's name under $SESSION_JOURNAL_DIR or ~/journal)
  --format md|html|both: which reports to write (default both, or $SESSION_JOURNAL_FORMAT)
  The session is $CLAUDE_SESSION_ID / $SESSION_JOURNAL_SESSION when set (the hook takes it from Claude).`;

interface Where {
  readonly project: string;
  readonly dir: string;
  readonly format: Format;
}

function where(project: string | undefined, dir: string | undefined, format: string | undefined, cwd = process.cwd()): Where | Error {
  const f = format ?? process.env["SESSION_JOURNAL_FORMAT"] ?? "both";
  if (f !== "md" && f !== "html" && f !== "both") return new Error(`--format takes md, html or both, not ${f}`);
  const p = project ?? projectOf(cwd);
  return { project: p, dir: dir ?? journalDir(p), format: f };
}

function readText(v: string | undefined): string | undefined {
  if (v === undefined) return undefined;
  return v === "-" ? readFileSync(0, "utf8") : v;
}

function session(): string | undefined {
  return process.env["SESSION_JOURNAL_SESSION"] ?? process.env["CLAUDE_SESSION_ID"];
}

function save(w: Where, e: Entry): void {
  appendEntry(w.dir, e);
  writeReports(readJournal(w.dir, w.project), w.format, Date.now());
}

const COMMON = {
  project: { type: "string" },
  dir: { type: "string" },
  format: { type: "string" },
  status: { type: "string" },
  turn: { type: "string" },
  title: { type: "string" },
  link: { type: "string", multiple: true },
  message: { type: "string" },
  summary: { type: "string" },
  json: { type: "boolean", default: false },
  n: { type: "string", short: "n" },
  help: { type: "boolean", short: "h", default: false },
} as const;

function fail(msg: string): number {
  process.stderr.write(`journal: ${msg}\n`);
  return 2;
}

/** The hook: Claude Code sends {session_id, prompt, cwd, ...} on stdin. It never fails the prompt: any problem is
 * written to stderr and the hook exits 0. */
export function hook(stdin: string, now = Date.now()): string | undefined {
  const v = parseJson(stdin);
  if (!isRecord(v)) return "the hook's input is not a JSON object";
  const prompt = v["prompt"];
  if (typeof prompt !== "string" || prompt.trim() === "") return undefined;
  const cwd = typeof v["cwd"] === "string" ? v["cwd"] : process.cwd();
  const w = where(undefined, undefined, undefined, cwd);
  if (w instanceof Error) return w.message;
  const id = newId(now);
  const sid = typeof v["session_id"] === "string" ? v["session_id"] : undefined;
  save(w, { id, at: now, kind: "message", turn: id, host: thisHost(), text: prompt, ...(sid === undefined ? {} : { session: sid }) });
  return undefined;
}

export async function main(argv: readonly string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (cmd === undefined || cmd === "--help" || cmd === "-h" || cmd === "help") {
    process.stdout.write(`${USAGE}\n`);
    return cmd === undefined ? 2 : 0;
  }
  if (cmd === "view") {
    const opts: string[] = [];
    const viewArgs: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i] ?? "";
      if (["--project", "--dir", "--format"].includes(a)) opts.push(a, rest[++i] ?? "");
      else viewArgs.push(a);
    }
    const { values } = parseArgs({ args: opts, options: { project: { type: "string" }, dir: { type: "string" }, format: { type: "string" } } });
    const w = where(values.project, values.dir, values.format);
    if (w instanceof Error) return fail(w.message);
    const [{ runView }, { brief, pinSummary, renderBody, renderText, subText }] = await Promise.all([import("../lib/view.ts"), import("./render.ts")]);
    return runView(
      {
        name: `journal-${w.project}`,
        title: `Journal: ${w.project}`,
        defaultIntervalS: 5,
        usage: USAGE,
        collect: () => Promise.resolve(readJournal(w.dir, w.project)),
        text: renderText,
        body: renderBody,
        sub: subText,
        brief,
        pin: pinSummary,
      },
      viewArgs,
    );
  }
  if (cmd === "hook") {
    let input: string;
    try {
      input = readFileSync(0, "utf8");
    } catch {
      return 0;
    }
    const err = hook(input);
    if (err !== undefined) process.stderr.write(`journal hook: ${err}\n`);
    return 0;
  }

  let parsed;
  try {
    parsed = parseArgs({ args: [...rest], options: COMMON, allowPositionals: true, strict: true });
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
  const { values: o, positionals } = parsed;
  if (o.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const w = where(o.project, o.dir, o.format);
  if (w instanceof Error) return fail(w.message);
  if (o.status !== undefined && !isStatus(o.status)) return fail(`--status takes ${STATUSES.join(", ")}, not ${o.status}`);
  const status = isStatus(o.status) ? o.status : undefined;
  const links = o.link ?? [];
  const now = Date.now();
  const sid = session();
  const base = { host: thisHost(), ...(sid === undefined ? {} : { session: sid }), ...(links.length > 0 ? { links } : {}) };

  switch (cmd) {
    case "add": {
      const message = readText(o.message);
      if (message === undefined || message.trim() === "") return fail("add needs --message <text> (- reads stdin)");
      const id = newId(now);
      appendEntry(w.dir, { id, at: now, kind: "message", turn: id, text: message, title: o.title ?? titleOf(message), ...base, ...(status === undefined ? {} : { status }) });
      const summary = readText(o.summary);
      if (summary !== undefined && summary.trim() !== "") {
        appendEntry(w.dir, { id: newId(now + 1), at: now + 1, kind: "summary", turn: id, text: summary, ...base, status: status ?? "done" });
      }
      writeReports(readJournal(w.dir, w.project), w.format, now);
      process.stdout.write(`${id}\n`);
      return 0;
    }
    case "summary":
    case "update": {
      const text = readText(positionals[0] ?? o.summary);
      if (text === undefined || text.trim() === "") return fail(`${cmd} needs its text (- reads stdin)`);
      const j = readJournal(w.dir, w.project);
      const turn = o.turn ?? targetTurn(j, sid)?.id;
      if (turn === undefined) return fail(`no turn to add to in ${w.dir}: journal add --message first`);
      if (o.turn !== undefined && !j.turns.some((t) => t.id === o.turn)) return fail(`no turn ${o.turn} in ${w.dir}`);
      const st = status ?? (cmd === "summary" ? "done" : undefined);
      save(w, { id: newId(now), at: now, kind: cmd, turn, text, ...base, ...(st === undefined ? {} : { status: st }) });
      process.stdout.write(`${turn}\n`);
      return 0;
    }
    case "list": {
      const j = readJournal(w.dir, w.project);
      const n = o.n === undefined ? j.turns.length : Number(o.n);
      if (!Number.isFinite(n) || n < 0) return fail("-n takes a number");
      if (o.json) {
        process.stdout.write(`${JSON.stringify({ project: j.project, dir: j.dir, turns: j.turns.slice(0, n) }, null, 2)}\n`);
      } else {
        await (await import("../lib/viewer.ts")).learnFormats();
        for (const t of j.turns.slice(0, n)) process.stdout.write(`${t.id}  ${dateClock(t.at).padEnd(24)}  ${t.status.padEnd(9)}  ${t.title}\n`);
      }
      return 0;
    }
    case "path":
      process.stdout.write(`${w.dir}\n`);
      return 0;
    case "render": {
      for (const f of writeReports(readJournal(w.dir, w.project), w.format, now)) process.stdout.write(`${f}\n`);
      return 0;
    }
    default:
      return fail(`unknown command ${cmd}; journal --help lists them`);
  }
}
