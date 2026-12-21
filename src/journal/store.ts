// The journal: a running record of what the user asked and what the agent did about it, one folder per project.
//
//   <root>/<project>/entries.jsonl   the record, append-only, one JSON entry per line (the only thing ever read)
//   <root>/<project>/journal.md      the report as markdown, rewritten after every write
//   <root>/<project>/journal.html    the same report as one self-contained page
//
// <root> is $SESSION_JOURNAL_DIR, else ~/journal. <project> is the git top-level's name of the working directory (its
// own name outside git). Appends are single O_APPEND writes, so two agents in one project never interleave a line.
//
// An entry is one of:
//   message  a user message, verbatim: it opens a turn (the hook writes these, or `journal add --message`)
//   summary  what the agent did about a turn, and where that left it (status); the latest summary is the turn's
//   update   a progress note on a turn while it runs, with an optional status
// A summary or update names its turn by id; without one it goes to the newest turn of its session, else the newest.

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { basename, dirname, join } from "node:path";
import { CSS, esc } from "../lib/html.ts";
import { isRecord, parseJson } from "../lib/json.ts";

export const STATUSES = ["working", "done", "needs-you", "blocked", "dropped"] as const;
export type Status = (typeof STATUSES)[number];
export type Kind = "message" | "summary" | "update";
export type Format = "md" | "html" | "both";

export interface Entry {
  readonly id: string;
  readonly at: number;
  readonly kind: Kind;
  /** The turn a summary or update belongs to; a message is its own turn. */
  readonly turn: string;
  readonly host: string;
  readonly session?: string;
  readonly title?: string;
  readonly text: string;
  readonly status?: Status;
  readonly links?: readonly string[];
}

export interface Update {
  readonly at: number;
  readonly kind: "summary" | "update";
  readonly text: string;
  readonly status?: Status;
  readonly links: readonly string[];
}

export interface Turn {
  readonly id: string;
  readonly at: number;
  readonly host: string;
  readonly session?: string;
  readonly title: string;
  readonly message: string;
  /** The latest summary, when there is one. */
  readonly summary?: string;
  readonly status: Status;
  /** Every summary and update, oldest first. */
  readonly updates: readonly Update[];
  readonly links: readonly string[];
  /** When anything last happened to it. */
  readonly lastAt: number;
}

export interface Journal {
  readonly project: string;
  readonly dir: string;
  readonly turns: readonly Turn[];
  /** Lines of entries.jsonl that did not read as entries. */
  readonly skipped: number;
}

export function isStatus(v: unknown): v is Status {
  return typeof v === "string" && (STATUSES as readonly string[]).includes(v);
}

export function journalRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env["SESSION_JOURNAL_DIR"] ?? join(homedir(), "journal");
}

/** The project a directory belongs to: its repository's name, the same from every worktree of it (the folder that
 * holds the shared .git), else the git top-level's name, else the directory's own. */
export function projectOf(cwd: string): string {
  try {
    const [common = "", top = ""] = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir", "--show-toplevel"], {
      cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    }).trim().split("\n");
    if (basename(common) === ".git") return basename(dirname(common));
    if (top !== "") return basename(top);
  } catch {
    // not a git checkout
  }
  return basename(cwd) || "home";
}

export function journalDir(project: string, root = journalRoot()): string {
  return join(root, project.replace(/[^\w.-]+/g, "-"));
}

export function newId(at: number): string {
  return `${at.toString(36)}-${randomBytes(3).toString("hex")}`;
}

/** A message's title: its first line that says something, cut to 80 characters. */
export function titleOf(text: string): string {
  const line = text.split("\n").map((l) => l.trim()).find((l) => l !== "") ?? "(empty)";
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

function toEntry(v: unknown): Entry | undefined {
  if (!isRecord(v)) return undefined;
  const { id, at, kind, turn, host, text } = v;
  if (typeof id !== "string" || typeof at !== "number" || typeof turn !== "string" || typeof host !== "string" || typeof text !== "string") return undefined;
  if (kind !== "message" && kind !== "summary" && kind !== "update") return undefined;
  const links = Array.isArray(v["links"]) ? v["links"].filter((l): l is string => typeof l === "string") : [];
  return {
    id, at, kind, turn, host, text,
    ...(typeof v["session"] === "string" ? { session: v["session"] } : {}),
    ...(typeof v["title"] === "string" ? { title: v["title"] } : {}),
    ...(isStatus(v["status"]) ? { status: v["status"] } : {}),
    ...(links.length > 0 ? { links } : {}),
  };
}

export function parseEntries(jsonl: string): { entries: Entry[]; skipped: number } {
  const entries: Entry[] = [];
  let skipped = 0;
  for (const line of jsonl.split("\n")) {
    if (line.trim() === "") continue;
    const e = toEntry(parseJson(line));
    if (e === undefined) skipped++;
    else entries.push(e);
  }
  return { entries, skipped };
}

/** Entries folded into turns, newest first. A summary or update whose turn is unknown opens a turn of its own. */
export function foldTurns(entries: readonly Entry[]): Turn[] {
  const byId = new Map<string, { t: Omit<Turn, "updates" | "links"> & { updates: Update[]; links: string[] } }>();
  for (const e of [...entries].sort((a, b) => a.at - b.at)) {
    if (e.kind === "message") {
      byId.set(e.id, {
        t: {
          id: e.id, at: e.at, host: e.host, title: e.title ?? titleOf(e.text), message: e.text, status: e.status ?? "working",
          ...(e.session === undefined ? {} : { session: e.session }), updates: [], links: [...(e.links ?? [])], lastAt: e.at,
        },
      });
      continue;
    }
    let slot = byId.get(e.turn);
    if (slot === undefined) {
      slot = { t: { id: e.turn, at: e.at, host: e.host, title: e.title ?? titleOf(e.text), message: "", status: "working", updates: [], links: [], lastAt: e.at } };
      byId.set(e.turn, slot);
    }
    const t = slot.t;
    t.updates.push({ at: e.at, kind: e.kind, text: e.text, links: e.links ?? [], ...(e.status === undefined ? {} : { status: e.status }) });
    for (const l of e.links ?? []) if (!t.links.includes(l)) t.links.push(l);
    slot.t = {
      ...t,
      ...(e.kind === "summary" ? { summary: e.text } : {}),
      ...(e.title !== undefined && t.message === "" ? { title: e.title } : {}),
      status: e.status ?? (e.kind === "summary" && t.status === "working" ? "done" : t.status),
      lastAt: Math.max(t.lastAt, e.at),
    };
  }
  return [...byId.values()].map((s) => s.t).sort((a, b) => b.at - a.at);
}

export function readJournal(dir: string, project: string): Journal {
  const file = join(dir, "entries.jsonl");
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  const { entries, skipped } = parseEntries(text);
  return { project, dir, turns: foldTurns(entries), skipped };
}

/** The turn a summary or update with no turn named goes to: the newest of its session, else the newest. */
export function targetTurn(j: Journal, session: string | undefined): Turn | undefined {
  return (session === undefined ? undefined : j.turns.find((t) => t.session === session)) ?? j.turns[0];
}

export function appendEntry(dir: string, e: Entry): void {
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, "entries.jsonl"), `${JSON.stringify(e)}\n`);
}

function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.${String(process.pid)}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

export function writeReports(j: Journal, format: Format, now: number): string[] {
  const out: string[] = [];
  if (format !== "html") {
    writeAtomic(join(j.dir, "journal.md"), renderMarkdown(j, now));
    out.push(join(j.dir, "journal.md"));
  }
  if (format !== "md") {
    writeAtomic(join(j.dir, "journal.html"), renderHtmlReport(j, now));
    out.push(join(j.dir, "journal.html"));
  }
  return out;
}

export function thisHost(): string {
  return hostname();
}

// ── the reports ──────────────────────────────────────────────────────────────────────────────────────────────────

export const STATUS_MARK: Readonly<Record<Status, string>> = {
  working: "⏳ working",
  done: "✅ done",
  "needs-you": "🙋 needs you",
  blocked: "⛔ blocked",
  dropped: "🗑 dropped",
};

function stamp(at: number): string {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${String(d.getFullYear())}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export const dayOf = (at: number): string => stamp(at).slice(0, 10);
export const timeOf = (at: number): string => stamp(at).slice(11);

/** Markdown that shows a title literally in a heading or link text. */
function mdInline(s: string): string {
  return s.replace(/[\\`*_[\]<>#|]/g, (c) => `\\${c}`);
}

function quote(text: string): string {
  return text.split("\n").map((l) => (l === "" ? ">" : `> ${l}`)).join("\n");
}

export function anchor(t: Turn): string {
  return `t-${t.id}`;
}

export function renderMarkdown(j: Journal, now: number): string {
  const lines = [`# Journal: ${mdInline(j.project)}`, "", `_${String(j.turns.length)} turns · updated ${stamp(now)}_`, ""];
  const open = j.turns.filter((t) => t.status === "needs-you" || t.status === "blocked");
  if (open.length > 0) {
    lines.push("## Waiting on you", "", ...open.map((t) => `- [${mdInline(t.title)}](#${anchor(t)}): ${STATUS_MARK[t.status]}`), "");
  }
  lines.push("## Contents", "");
  for (const t of j.turns) lines.push(`- ${dayOf(t.at)} ${timeOf(t.at)} · [${mdInline(t.title)}](#${anchor(t)}) · ${STATUS_MARK[t.status]}`);
  let day = "";
  for (const t of j.turns) {
    if (dayOf(t.at) !== day) {
      day = dayOf(t.at);
      lines.push("", `## ${day}`);
    }
    lines.push("", `<a id="${anchor(t)}"></a>`, `### ${timeOf(t.at)} · ${mdInline(t.title)} · ${STATUS_MARK[t.status]}`, "");
    lines.push(`<sub>${t.host}${t.session === undefined ? "" : ` · session ${t.session.slice(0, 8)}`}</sub>`, "");
    if (t.message !== "") lines.push(quote(t.message), "");
    if (t.summary !== undefined) lines.push("**Summary**", "", t.summary, "");
    const notes = t.updates.filter((u) => u.kind === "update");
    if (notes.length > 0) {
      lines.push("**Updates**", "");
      for (const u of notes) lines.push(`- ${timeOf(u.at)}${u.status === undefined ? "" : ` · ${STATUS_MARK[u.status]}`} · ${u.text.replace(/\n/g, " ")}`);
      lines.push("");
    }
    if (t.links.length > 0) lines.push(`**Links:** ${t.links.map((l) => `<${l}>`).join(" · ")}`, "");
  }
  return `${lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}

const TONE: Readonly<Record<Status, string>> = { working: "info", done: "ok", "needs-you": "warn", blocked: "bad", dropped: "muted" };

/** Paragraphs from plain text, escaped; bare URLs become links. */
export function paras(text: string): string {
  return text.split(/\n{2,}/).map((p) =>
    `<p>${esc(p).replace(/https?:\/\/[^\s<>"']+/g, (u) => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`).replace(/\n/g, "<br>")}</p>`).join("");
}

export function statusPill(s: Status): string {
  return `<span class="pill ${TONE[s]}">${esc(STATUS_MARK[s])}</span>`;
}

const REPORT_CSS = `${CSS}
.report { display: grid; grid-template-columns: minmax(200px, 300px) 1fr; gap: 14px; padding: 12px; }
.report nav { position: sticky; top: 8px; align-self: start; max-height: calc(100vh - 16px); overflow: auto; }
.report nav a { display: block; padding: 2px 4px; color: var(--fg); text-decoration: none; border-radius: 4px; }
.report nav a:hover { background: var(--card); }
.report nav .day { color: var(--muted); margin-top: 8px; font-size: 11.5px; }
.turn { border: 1px solid var(--line); border-radius: 8px; padding: 8px 12px; margin-bottom: 10px; scroll-margin-top: 8px; }
.turn h3 { margin: 0 0 4px; font-size: 13.5px; }
blockquote { margin: 6px 0; padding: 4px 10px; border-left: 3px solid var(--accent); background: var(--card); white-space: pre-wrap; }
.updates { margin: 4px 0 0; padding-left: 18px; }
@media (max-width: 700px) { .report { grid-template-columns: 1fr; } .report nav { position: static; max-height: none; } }`;

export function renderHtmlReport(j: Journal, now: number): string {
  let day = "";
  const nav: string[] = [];
  const body: string[] = [];
  for (const t of j.turns) {
    if (dayOf(t.at) !== day) {
      day = dayOf(t.at);
      nav.push(`<div class="day">${day}</div>`);
      body.push(`<h2>${day}</h2>`);
    }
    nav.push(`<a href="#${anchor(t)}"><span class="muted">${timeOf(t.at)}</span> ${esc(t.title)} ${statusPill(t.status)}</a>`);
    const notes = t.updates.filter((u) => u.kind === "update");
    body.push(`<article class="turn" id="${anchor(t)}"><h3>${timeOf(t.at)} · ${esc(t.title)} ${statusPill(t.status)}</h3>
<div class="muted">${esc(t.host)}${t.session === undefined ? "" : ` · session ${esc(t.session.slice(0, 8))}`}</div>
${t.message === "" ? "" : `<blockquote>${esc(t.message)}</blockquote>`}
${t.summary === undefined ? "" : `<div><b>Summary</b>${paras(t.summary)}</div>`}
${notes.length === 0 ? "" : `<b>Updates</b><ul class="updates">${notes.map((u) => `<li><span class="muted">${timeOf(u.at)}</span>${u.status === undefined ? "" : ` ${statusPill(u.status)}`} ${esc(u.text)}</li>`).join("")}</ul>`}
${t.links.length === 0 ? "" : `<div><b>Links</b> ${t.links.map((l) => `<a href="${esc(l)}" target="_blank" rel="noopener">${esc(l)}</a>`).join(" · ")}</div>`}
</article>`);
  }
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Journal: ${esc(j.project)}</title><style>${REPORT_CSS}</style></head>
<body><header class="app"><h1>Journal: ${esc(j.project)}</h1><span class="sub">${String(j.turns.length)} turns · updated ${stamp(now)}</span></header>
<div class="report"><nav>${nav.join("\n")}</nav><main>${body.length === 0 ? `<div class="empty">Nothing recorded yet.</div>` : body.join("\n")}</main></div>
</body></html>
`;
}
