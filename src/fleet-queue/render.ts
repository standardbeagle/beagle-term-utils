import { actionButton } from "../lib/actions.ts";
import { choose, filterBar, toggle, token } from "../lib/filter.ts";
import { ago, dot, html, type Html, pill, type Tone } from "../lib/html.ts";
import { mdText } from "../lib/pin.ts";
import { clock, number } from "../lib/formats.ts";
import { duration } from "../lib/time.ts";
import type { Owner, QueueModel, Task, TaskState } from "./model.ts";

const TONE: Record<TaskState, Tone> = { running: "ok", stalled: "bad", waiting: "warn", held: "info" };

function gb(mb: number): string {
  return mb >= 1024 ? `${number(mb / 1024, mb >= 10240 ? 0 : 1)}G` : `${number(mb)}M`;
}

/** What the task books: "4c 6.0G". */
export function sizeText(t: Task): string {
  const parts: string[] = [];
  if (t.cores !== undefined) parts.push(`${number(t.cores, Number.isInteger(Number(t.cores.toFixed(1))) ? 0 : 1)}c`);
  if (t.memMb !== undefined) parts.push(gb(t.memMb));
  return parts.join(" ");
}

/** What the task uses: "2.6c now · peak 7.6c 1.6G". */
export function useText(t: Task): string {
  const parts: string[] = [];
  if (t.state === "running" && t.cpuNow !== undefined) parts.push(`${number(t.cpuNow, 1)}c now`);
  if (t.peakCores !== undefined && t.peakCores > 0) {
    parts.push(`peak ${number(t.peakCores, 1)}c${t.peakMemMb !== undefined && t.peakMemMb > 0 ? ` ${gb(t.peakMemMb)}` : ""}`);
  }
  return parts.join(" · ");
}

/** How long the task has been in its state: "ran 12m", "waited 3m". */
export function ageText(t: Task, now: number): string {
  if (t.state === "running" || t.state === "held") {
    return t.startedAt === undefined ? "" : `${t.state === "running" ? "ran" : "held"} ${duration(now - t.startedAt)}`;
  }
  return t.queuedAt === undefined ? "" : `waited ${duration(now - t.queuedAt)}`;
}

/** ageText for the panel: the same words, kept current by the page's clock. */
function ageHtml(t: Task, now: number): Html | string {
  if (t.state === "running" || t.state === "held") {
    return t.startedAt === undefined ? "" : ago(t.startedAt, now, t.state === "running" ? "ran " : "held ");
  }
  return t.queuedAt === undefined ? "" : ago(t.queuedAt, now, "waited ");
}

export function whereText(t: Task): string {
  return t.position === undefined ? t.machine : `${t.machine} #${t.position}`;
}

function ownerMeta(o: Owner): string {
  return [o.tool, o.project, o.host, o.activity].filter((x) => x !== undefined).join(" · ");
}

/** The queue in a few words, for the terminal's status line. */
export function brief(m: QueueModel): string {
  const c = m.counts;
  const parts = [`${c.running} running`, `${c.waiting} waiting`];
  if (c.stalled > 0) parts.push(`${c.stalled} stalled`);
  if (m.error !== undefined) parts.push("! fleet top failed");
  return parts.join(" · ");
}

export function headline(m: QueueModel, now: number): string {
  const c = m.counts;
  const parts = [`${c.running} running`, `${c.waiting} waiting`];
  if (c.stalled > 0) parts.push(`${c.stalled} stalled`);
  if (c.held > 0) parts.push(`${c.held} held`);
  if (m.oldestWait !== undefined) parts.push(`oldest wait ${duration(now - m.oldestWait.since)} (${m.oldestWait.task})`);
  return parts.join(" · ");
}

export function renderText(m: QueueModel, now: number): string {
  const lines = [`Fleet queue · ${clock(m.at, now)} — ${headline(m, now)}`];
  if (m.error !== undefined) lines.push(`  ! ${m.error}`);
  if (m.owners.length === 0 && m.error === undefined) lines.push("  nothing queued or running");
  for (const o of m.owners) {
    lines.push("", `▸ ${o.label}${ownerMeta(o) === "" ? "" : `  (${ownerMeta(o)})`}`);
    const rows = o.tasks.map((t) => [t.state, t.name, t.kind, whereText(t), sizeText(t), ageText(t, now), useText(t)]);
    const widths = [0, 1, 2, 3, 4, 5].map((i) => Math.max(...rows.map((r) => (r[i] ?? "").length)));
    for (const r of rows) {
      lines.push(`  ${r.map((cell, i) => (i < widths.length ? cell.padEnd(widths[i] ?? 0) : cell)).join("  ").trimEnd()}`);
    }
  }
  const busy = m.machines.map((x) => `${x.name} ${x.running}▶ ${x.waiting}⏸${x.state === "ok" ? "" : ` (${x.state})`}`);
  if (busy.length > 0) lines.push("", `machines: ${busy.join(" · ")}`);
  return lines.join("\n");
}

function taskRow(t: Task, now: number): Html {
  return html`<tr data-row data-f-state="${t.state}" data-f-machine="${token(t.machine)}">
<td>${dot(TONE[t.state])}${t.state}</td>
<td><b>${t.name}</b></td>
<td>${t.kind}</td>
<td class="wrap muted">${t.detail ?? ""}</td>
<td>${whereText(t)}</td>
<td class="num">${sizeText(t)}</td>
<td class="num">${ageHtml(t, now)}</td>
<td class="muted">${useText(t)}</td>
<td>${t.cancel.length === 0 ? "" : actionButton("cancel", "Cancel…", { id: t.id, machine: t.machine }, {
    question: `Cancel ${t.name} on ${t.machine}? It is ${t.state}; cancelling ends the run.`, yes: "Cancel the run",
  })}</td>
</tr>`;
}

function ownerSection(o: Owner, now: number): Html {
  const n = (s: TaskState): number => o.tasks.filter((t) => t.state === s).length;
  const pills = (["running", "stalled", "waiting", "held"] as const)
    .filter((s) => n(s) > 0)
    .map((s) => pill(`${n(s)} ${s}`, TONE[s]));
  return html`<section data-key="${o.key}" data-f-tool="${token(o.tool ?? "none")}"><h2 data-collapse>${o.label}<span class="muted">${ownerMeta(o)}</span>${pills}${
  o.processId === undefined ? "" : actionButton("terminal", "Go to terminal", { processId: o.processId })}</h2>
<table><tr><th>state</th><th>task</th><th>kind</th><th>runs</th><th>where</th><th class="num">booked</th><th class="num">time</th><th>use</th><th></th></tr>
${o.tasks.map((t) => taskRow(t, now))}</table></section>`;
}

/** The panel's contents. */
export function renderBody(m: QueueModel, now: number): Html {
  const c = m.counts;
  const stats = html`<div class="stats">
<span class="stat">${dot("ok")}<b>${c.running}</b> running</span>
<span class="stat">${dot("warn")}<b>${c.waiting}</b> waiting</span>
${c.stalled > 0 ? html`<span class="stat">${dot("bad")}<b>${c.stalled}</b> stalled</span>` : ""}
${c.held > 0 ? html`<span class="stat">${dot("info")}<b>${c.held}</b> held</span>` : ""}
${m.oldestWait === undefined ? "" : html`<span class="stat">oldest wait <b>${ago(m.oldestWait.since, now)}</b> · ${m.oldestWait.task}</span>`}
${m.machines.map((x) => html`<span class="stat ${x.state === "ok" ? "" : "bad"}">${x.name} <b>${x.running}</b>▶ <b>${x.waiting}</b>⏸${x.state === "ok" ? "" : ` ${x.state}`}</span>`)}
</div>`;
  const tasks = m.owners.flatMap((o) => o.tasks);
  const filters = tasks.length === 0 ? "" : filterBar([
    toggle("state", "stalled", "only stalled"),
    toggle("state", "waiting", "only waiting"),
    toggle("state", "running", "only running"),
    choose("machine", "every machine", tasks.map((t) => token(t.machine))),
    choose("tool", "every tool", m.owners.map((o) => token(o.tool ?? "none"))),
  ]);
  return html`${stats}
${filters}
${m.error === undefined ? "" : html`<div class="err">${m.error}</div>`}
${m.owners.length === 0 && m.error === undefined ? html`<div class="empty">Nothing is queued or running on the fleet.</div>` : ""}
${m.owners.map((o) => ownerSection(o, now))}
<footer>by agent and task · from beaglectl fleet top · <time data-local="${String(m.at)}">${clock(m.at, now)}</time></footer>`;
}

/** The queue in one pinned line: counts, then what stalls and the oldest wait. */
export function pinSummary(m: QueueModel, now: number): string {
  const parts = [`**fleet** ${brief(m)}`];
  const stalled = m.owners.flatMap((o) => o.tasks).filter((t) => t.state === "stalled");
  if (stalled.length > 0) {
    const named = stalled.slice(0, 3).map((t) => `${mdText(t.name)} on ${mdText(t.machine)}`).join(", ");
    parts.push(`stalled: ${named}${stalled.length > 3 ? ` +${String(stalled.length - 3)}` : ""}`);
  }
  if (m.oldestWait !== undefined) parts.push(`oldest wait ${duration(now - m.oldestWait.since)}`);
  return parts.join(" · ");
}

/** A few lines of detail for the --status item's tooltip: the headline, what stalls or waits longest, busy machines. */
export function statusDetail(m: QueueModel, now: number): string[] {
  const lines = [headline(m, now)];
  if (m.error !== undefined) lines.push(`! ${m.error}`);
  const tasks = m.owners.flatMap((o) => o.tasks.map((t) => ({ o, t })));
  const stalled = tasks.filter(({ t }) => t.state === "stalled");
  for (const { o, t } of stalled.slice(0, 3)) lines.push(`stalled: ${t.name} on ${t.machine} (${o.label}) ${ageText(t, now)}`.trimEnd());
  if (stalled.length > 3) lines.push(`… and ${String(stalled.length - 3)} more stalled`);
  const busy = m.machines.filter((x) => x.running + x.waiting > 0).slice(0, 4)
    .map((x) => `${x.name} ${String(x.running)}▶ ${String(x.waiting)}⏸`);
  if (busy.length > 0) lines.push(`machines: ${busy.join(" · ")}`);
  return lines;
}
