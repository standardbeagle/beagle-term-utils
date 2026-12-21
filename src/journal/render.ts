// The journal as a view (`journal view`): the panel shows what changed lately (the update list) and every turn to
// jump to (the navigation), each turn opening in place to the user's message, the summary and its updates.

import { choose, filterBar, toggle } from "../lib/filter.ts";
import { ago, html, type Html, pill, type Tone } from "../lib/html.ts";
import { mdText } from "../lib/pin.ts";
import { anchor, dayOf, type Journal, STATUS_MARK, type Status, timeOf, type Turn } from "./store.ts";

const TONE: Readonly<Record<Status, Tone>> = { working: "info", done: "ok", "needs-you": "warn", blocked: "bad", dropped: "muted" };
/** How many of the latest changes the update list shows. */
const RECENT = 12;
/** How much of a long message the panel shows before "…". */
const CLIP = 600;

export function counts(j: Journal): Record<Status, number> {
  const c: Record<Status, number> = { working: 0, done: 0, "needs-you": 0, blocked: 0, dropped: 0 };
  for (const t of j.turns) c[t.status]++;
  return c;
}

/** Everything that happened, newest first: messages, summaries and updates, each with its turn. */
export function recent(j: Journal, n = RECENT): { at: number; turn: Turn; what: string; status?: Status }[] {
  const all = j.turns.flatMap((t) => [
    ...(t.message === "" ? [] : [{ at: t.at, turn: t, what: `asked: ${t.title}` }]),
    ...t.updates.map((u) => ({ at: u.at, turn: t, what: `${u.kind === "summary" ? "summary" : "update"}: ${u.text.split("\n")[0] ?? ""}`, ...(u.status === undefined ? {} : { status: u.status }) })),
  ]);
  return all.sort((a, b) => b.at - a.at).slice(0, n);
}

function clip(s: string): string {
  return s.length > CLIP ? `${s.slice(0, CLIP - 1)}…` : s;
}

function turnBlock(t: Turn, now: number, open: boolean): Html {
  const notes = t.updates.filter((u) => u.kind === "update");
  return html`<details id="${anchor(t)}" class="turn" data-row data-f-status="${t.status}" data-f-host="${t.host}"${open ? html` open` : ""}>
<summary><span class="muted">${timeOf(t.at)}</span> <b>${t.title}</b> ${pill(STATUS_MARK[t.status], TONE[t.status])} <span class="muted">${ago(t.lastAt, now)}${notes.length === 0 ? "" : ` · ${String(notes.length)} update${notes.length === 1 ? "" : "s"}`}</span></summary>
${t.message === "" ? "" : html`<blockquote>${clip(t.message)}</blockquote>`}
${t.summary === undefined ? html`<div class="muted">no summary yet</div>` : html`<div class="summary">${t.summary}</div>`}
${notes.length === 0 ? "" : html`<ul class="updates">${notes.map((u) => html`<li><span class="muted">${timeOf(u.at)}</span> ${u.status === undefined ? "" : pill(STATUS_MARK[u.status], TONE[u.status])} ${u.text}</li>`)}</ul>`}
${t.links.length === 0 ? "" : html`<div class="links">${t.links.map((l) => html`<a href="${l}" target="_blank" rel="noopener">${l}</a> `)}</div>`}
</details>`;
}

const STYLE = html`<style>
.turn { border-top: 1px solid var(--line); padding: 4px 10px; scroll-margin-top: 6px; }
.turn > summary { cursor: pointer; }
.turn blockquote { margin: 6px 0; padding: 4px 10px; border-left: 3px solid var(--accent); background: var(--card); white-space: pre-wrap; }
.turn .summary { white-space: pre-wrap; margin: 4px 0; }
.updates { margin: 4px 0; padding-left: 18px; }
.feed a, .nav a { color: var(--fg); text-decoration: none; } .feed a:hover, .nav a:hover { text-decoration: underline; }
.nav td:first-child { width: 1%; }
</style>`;

export function renderBody(j: Journal, now: number): Html {
  if (j.turns.length === 0) {
    return html`<div class="empty">Nothing recorded yet in ${j.dir}. The agent writes here with <code>journal add</code>, or the
<code>journal hook</code> UserPromptSubmit hook records each message as it is sent.</div>`;
  }
  const c = counts(j);
  const stats = (Object.keys(c) as Status[]).filter((s) => c[s] > 0).map((s) => html`<span class="stat">${pill(STATUS_MARK[s], TONE[s])} <b>${String(c[s])}</b></span>`);
  const feed = recent(j).map((r) => html`<tr><td class="muted">${timeOf(r.at)}</td><td class="wrap"><a href="#${anchor(r.turn)}">${r.what}</a> ${r.status === undefined ? "" : pill(STATUS_MARK[r.status], TONE[r.status])}</td></tr>`);
  let day = "";
  const nav: Html[] = [];
  for (const t of j.turns) {
    if (dayOf(t.at) !== day) {
      day = dayOf(t.at);
      nav.push(html`<tr><th colspan="3">${day}</th></tr>`);
    }
    nav.push(html`<tr data-row data-f-status="${t.status}"><td class="muted">${timeOf(t.at)}</td><td class="wrap"><a href="#${anchor(t)}">${t.title}</a></td><td>${pill(STATUS_MARK[t.status], TONE[t.status])}</td></tr>`);
  }
  const filters = filterBar([
    toggle("status", "needs-you", "needs you"),
    toggle("status", "working", "working"),
    toggle("status", "blocked", "blocked"),
    choose("host", "every host", j.turns.map((t) => t.host)),
  ]);
  return html`${STYLE}<div class="stats">${stats}</div>
${filters}
<section data-key="feed"><h2 data-collapse>Latest updates</h2><table class="feed">${feed}</table></section>
<section data-key="nav"><h2 data-collapse>Turns<span class="muted">${String(j.turns.length)}</span></h2><table class="nav">${nav}</table></section>
<section data-key="detail"><h2 data-collapse>Detail</h2>${j.turns.map((t, i) => turnBlock(t, now, i === 0))}</section>
<footer>${j.dir}/journal.md · journal.html${j.skipped > 0 ? ` · ${String(j.skipped)} unreadable lines skipped` : ""}</footer>`;
}

export function subText(j: Journal): string {
  return `${j.project} · ${String(j.turns.length)} turns`;
}

export function brief(j: Journal): string {
  const c = counts(j);
  return [`${String(j.turns.length)} turns`, ...(c["needs-you"] > 0 ? [`${String(c["needs-you"])} need you`] : []), ...(c.working > 0 ? [`${String(c.working)} working`] : [])].join(" · ");
}

/** "journal widget · 12 turns · 1 needs you · last: Merge and deploy… ✅ done" */
export function pinSummary(j: Journal): string {
  const last = j.turns[0];
  const c = counts(j);
  return [
    `**journal** ${mdText(j.project)}`,
    `${String(j.turns.length)} turns`,
    ...(c["needs-you"] > 0 ? [`${String(c["needs-you"])} need you`] : []),
    ...(last === undefined ? [] : [`last: ${mdText(last.title.length > 50 ? `${last.title.slice(0, 49)}…` : last.title)} ${STATUS_MARK[last.status]}`]),
  ].join(" · ");
}

export function renderText(j: Journal): string {
  const lines = [`Journal: ${j.project} (${j.dir}) · ${brief(j)}`];
  if (j.turns.length === 0) return `${lines[0] ?? ""}\nnothing recorded yet`;
  lines.push("", "latest:");
  for (const r of recent(j, 8)) lines.push(`  ${timeOf(r.at)}  ${r.what.slice(0, 100)}${r.status === undefined ? "" : `  [${r.status}]`}`);
  lines.push("", "turns:");
  for (const t of j.turns.slice(0, 30)) lines.push(`  ${dayOf(t.at)} ${timeOf(t.at)}  ${STATUS_MARK[t.status].padEnd(13)} ${t.title}`);
  if (j.turns.length > 30) lines.push(`  … ${String(j.turns.length - 30)} more in journal.md`);
  return lines.join("\n");
}
