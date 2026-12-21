import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { hook, main } from "./cli.ts";
import { pinSummary, recent, renderBody } from "./render.ts";
import { type Entry, foldTurns, parseEntries, projectOf, readJournal, renderHtmlReport, renderMarkdown, targetTurn, titleOf } from "./store.ts";

const T0 = Date.UTC(2026, 11, 18, 15, 0);
const M = 60_000;
const e = (over: Partial<Entry> & Pick<Entry, "id" | "kind" | "text">): Entry => ({ at: T0, turn: over.id, host: "runner2", ...over });

test("a turn is its message, its latest summary and every update; a summary moves working to done", () => {
  const turns = foldTurns([
    e({ id: "a", kind: "message", text: "merge 410\nand deploy", session: "s1" }),
    e({ id: "u1", kind: "update", turn: "a", at: T0 + M, text: "merged", status: "working" }),
    e({ id: "s1", kind: "summary", turn: "a", at: T0 + 2 * M, text: "merged and deployed", links: ["https://x/410"] }),
    e({ id: "b", kind: "message", at: T0 + 3 * M, text: "check the drain", session: "s2" }),
  ]);
  assert.deepEqual(turns.map((t) => t.id), ["b", "a"], "newest first");
  const a = turns[1];
  assert.ok(a);
  assert.equal(a.title, "merge 410");
  assert.equal(a.summary, "merged and deployed");
  assert.equal(a.status, "done");
  assert.equal(a.updates.length, 2);
  assert.deepEqual(a.links, ["https://x/410"]);
  assert.equal(a.lastAt, T0 + 2 * M);
  assert.equal(turns[0]?.status, "working");
});

test("a status the agent sets stands: needs-you stays needs-you after a summary that says so", () => {
  const [t] = foldTurns([
    e({ id: "a", kind: "message", text: "deploy acme" }),
    e({ id: "s", kind: "summary", turn: "a", at: T0 + M, text: "removes legacy routes; deploy?", status: "needs-you" }),
  ]);
  assert.equal(t?.status, "needs-you");
});

test("summary and update go to the newest turn of the session, else the newest", () => {
  const j = { project: "p", dir: "/x", skipped: 0, turns: foldTurns([
    e({ id: "a", kind: "message", text: "one", session: "s1" }),
    e({ id: "b", kind: "message", at: T0 + M, text: "two", session: "s2" }),
  ]) };
  assert.equal(targetTurn(j, "s1")?.id, "a");
  assert.equal(targetTurn(j, "s9")?.id, "b");
  assert.equal(targetTurn(j, undefined)?.id, "b");
});

test("unreadable lines are skipped and counted, never fatal", () => {
  const { entries, skipped } = parseEntries(`${JSON.stringify(e({ id: "a", kind: "message", text: "x" }))}\nnot json\n{"id":1}\n\n`);
  assert.equal(entries.length, 1);
  assert.equal(skipped, 2);
});

test("titles: the first line that says something, cut to 80", () => {
  assert.equal(titleOf("\n\n  hello there \nmore"), "hello there");
  assert.equal(titleOf("x".repeat(100)).length, 80);
});

test("the reports: contents link to each turn, the user's words quoted, markup escaped", () => {
  const j = { project: "widget", dir: "/x", skipped: 0, turns: foldTurns([
    e({ id: "a", kind: "message", text: "use <b>bold</b> *here*", session: "s1" }),
    e({ id: "s", kind: "summary", turn: "a", at: T0 + M, text: "done, see https://example.com/pr/1", status: "needs-you" }),
  ]) };
  const md = renderMarkdown(j, T0 + 2 * M);
  assert.match(md, /## Waiting on you/);
  assert.match(md, /\[use \\<b\\>bold\\<\/b\\> \\\*here\\\*\]\(#t-a\)/);
  assert.match(md, /^> use <b>bold<\/b> \*here\*$/m);
  const page = renderHtmlReport(j, T0 + 2 * M);
  assert.match(page, /<a href="#t-a">/);
  assert.match(page, /&#60;b&#62;bold/);
  assert.doesNotMatch(page, /<b>bold<\/b>/);
  assert.match(page, /<a href="https:\/\/example.com\/pr\/1"/);
  const panel = renderBody(j, T0 + 2 * M).toString();
  assert.match(panel, /id="t-a"/);
  assert.match(panel, /href="#t-a"/);
  assert.match(pinSummary(j), /1 need you/);
  assert.equal(recent(j)[0]?.what, "summary: done, see https://example.com/pr/1");
});

test("the CLI and the hook write entries.jsonl and both reports in the journal's folder", async () => {
  const dir = mkdtempSync(join(tmpdir(), "journal-"));
  try {
    const out: string[] = [];
    const write = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((s: string) => { out.push(s); return true; });
    try {
      assert.equal(hook(JSON.stringify({ session_id: "s1", prompt: "  " }), T0), undefined, "an empty prompt records nothing");
      process.env["SESSION_JOURNAL_SESSION"] = "s1";
      assert.equal(await main(["add", "--dir", dir, "--project", "p", "--message", "catch me up"]), 0);
      assert.equal(await main(["update", "--dir", dir, "--project", "p", "reading the PRs"]), 0);
      assert.equal(await main(["summary", "--dir", dir, "--project", "p", "--status", "needs-you", "one decision left"]), 0);
      assert.equal(await main(["summary", "--dir", dir, "--project", "p", "--status", "nope", "x"]), 2);
      assert.equal(await main(["update", "--dir", dir, "--project", "p", "--turn", "missing", "x"]), 2);
    } finally {
      process.stdout.write = write;
      delete process.env["SESSION_JOURNAL_SESSION"];
    }
    const [t, ...more] = readJournal(dir, "p").turns;
    assert.ok(t);
    assert.equal(more.length, 0);
    assert.equal(t.status, "needs-you");
    assert.equal(t.updates.length, 2);
    assert.match(readFileSync(join(dir, "journal.md"), "utf8"), /catch me up/);
    assert.match(readFileSync(join(dir, "journal.html"), "utf8"), /one decision left/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a worktree writes to its repository's journal, not one named after the worktree's folder", () => {
  const root = mkdtempSync(join(tmpdir(), "journal-git-"));
  try {
    const repo = join(root, "widget");
    mkdirSync(repo);
    const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "ignore" });
    git(repo, "init", "-q");
    git(repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "x");
    git(repo, "worktree", "add", "-q", join(root, "widget-task-7"));
    mkdirSync(join(repo, "sub"));
    assert.equal(projectOf(repo), "widget");
    assert.equal(projectOf(join(repo, "sub")), "widget");
    assert.equal(projectOf(join(root, "widget-task-7")), "widget");
    assert.equal(projectOf(root), root.split("/").at(-1));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
