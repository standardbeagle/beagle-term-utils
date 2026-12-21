import { actionButton } from "../lib/actions.ts";
import { choose, filterBar, toggle, token } from "../lib/filter.ts";
import { mdText } from "../lib/pin.ts";
import { bar, html, type Html, inTime, pill, type Tone } from "../lib/html.ts";
import { duration, until } from "../lib/time.ts";
import { rateText } from "./burn.ts";
import { type AccountView, leftOf, TOOL_NAME, TOOL_ORDER, type UsageModel } from "./model.ts";
import { paceReport, utcClock } from "./pace.ts";
import type { Tool, UsageWindow } from "./probe.ts";
import { readingTone } from "./status-line.ts";
import { inRough, LEGEND, readingOf, type Reading, shortName, STATE_WORD, usedBar, usedLine, whenLine } from "./words.ts";

export function toneOf(leftPct: number | undefined): Tone {
  if (leftPct === undefined) return "muted";
  if (leftPct < 10) return "bad";
  if (leftPct < 30) return "warn";
  return "ok";
}

/** ["box1", "box1 opencode", "box1 win", "runner1"] as "box1 (+opencode, win), runner1". */
export function hostsText(places: readonly string[]): string {
  const byHost = new Map<string, string[]>();
  for (const p of places) {
    const [host = p, where] = p.split(" ");
    const extra = byHost.get(host) ?? [];
    if (where !== undefined) extra.push(where);
    byHost.set(host, extra);
  }
  return [...byHost.entries()]
    .map(([host, extra]) => (extra.length === 0 ? host : `${host} (${places.includes(host) ? "+" : ""}${extra.join(", ")})`))
    .join(", ");
}

function windowText(w: UsageWindow, now: number): string {
  const left = leftOf(w);
  const parts = [w.name];
  if (left !== undefined) parts.push(`${String(Math.round(100 - left))}% used`);
  if (w.remaining !== undefined) parts.push(w.remaining);
  if (w.resetsAt !== undefined) parts.push(`resets ${inRough(w.resetsAt, now)}`);
  if (w.note !== undefined) parts.push(`(${w.note})`);
  return parts.join(" ");
}

/** The best account of a tool to send work to now: most left in its tightest window. */
export function bestOf(model: UsageModel, tool: Tool): AccountView | undefined {
  return model.accounts
    .filter((a) => a.tool === tool && a.error === undefined && a.leftPct !== undefined)
    .reduce<AccountView | undefined>((best, a) => (best === undefined || (a.leftPct ?? 0) > (best.leftPct ?? 0) ? a : best), undefined);
}

/** The account of a tool this host's own terminals use (its WSL/Linux sign-in), when it has one and it reads. */
export function hereOf(model: UsageModel, tool: Tool): AccountView | undefined {
  const here = model.here;
  if (here === undefined) return undefined;
  return model.accounts
    .filter((a) => a.tool === tool && a.error === undefined && a.leftPct !== undefined && a.hosts.includes(here))
    .reduce<AccountView | undefined>((best, a) => (best === undefined || (a.leftPct ?? 0) > (best.leftPct ?? 0) ? a : best), undefined);
}

function bestText(model: UsageModel, tool: Tool, now: number): string | undefined {
  const b = bestOf(model, tool);
  if (b?.binding === undefined) return undefined;
  return `${TOOL_NAME[tool]}: ${b.label} ${windowText(b.binding, now)}`;
}

/** "use bob: on pace, 96% used, …" — the Claude account `ai-usage pace` picks, said as it says it. */
export function pickText(m: UsageModel, now: number): string | undefined {
  const r = paceReport(m, now);
  const id = r.pick ?? r.fallback;
  const a = m.accounts.find((x) => x.id === id);
  if (a === undefined) return r.accounts.some((p) => p.tool === "claude") ? "no Claude account has room under its pace" : undefined;
  const f = readingOf(a, now);
  return `${r.pick === undefined ? "if one must start" : "use"} ${shortName(a.label)} · ${[f.state, usedLine(f, r.pick !== undefined), whenLine(f, now)].filter((x) => x !== undefined && x !== "").join(" · ")}`;
}

/** One account's state and when, for the table: "over pace · 86% used, 44% expected by now · empty ~Mon 20:14Z (in ~4h), …". */
export function readingText(r: Reading, now: number): string {
  return [r.state, usedLine(r), whenLine(r, now)].filter((x) => x !== undefined && x !== "").join(" · ");
}

export function renderText(m: UsageModel, now: number): string {
  const lines = [`AI usage · read ${utcClock(m.at)} — ${String(m.accounts.length)} accounts on ${String(m.hostsProbed)} hosts`];
  const pick = pickText(m, now);
  if (pick !== undefined) lines.push(`Claude · ${pick}`);
  for (const tool of TOOL_ORDER) {
    const accts = m.accounts.filter((a) => a.tool === tool);
    if (accts.length === 0) continue;
    lines.push("", `▸ ${TOOL_NAME[tool]}`);
    for (const a of accts) {
      const r = readingOf(a, now);
      const said = readingText(r, now);
      lines.push(`  ${a.label}${a.plan === undefined ? "" : ` [${a.plan}]`} — ${hostsText(a.hosts)}`);
      if (a.error !== undefined) lines.push(`      ! ${a.error}`);
      else if (r.pace !== undefined && said !== "") lines.push(`      ${said}`);
      for (const w of a.windows) {
        const left = leftOf(w);
        const paced = r.pace !== undefined && w.name === r.window;
        const meter = left === undefined ? "" : `${usedBar(100 - left, paced ? r.expectedPct : undefined, 10)} `;
        lines.push(`      ${meter}${windowText(w, now)}`);
      }
    }
  }
  if (m.hostErrors.length > 0) {
    lines.push("", "hosts not read:", ...m.hostErrors.map((e) => `  ${e.host}: ${e.error}`));
  }
  if (m.accounts.some((a) => readingOf(a, now).expectedPct !== undefined)) lines.push("", LEGEND);
  return lines.join("\n");
}

function windowCells(w: UsageWindow, now: number, expectedPct?: number): Html {
  const left = leftOf(w);
  return html`<tr class="win">
<td class="muted">${w.name}</td>
<td>${left === undefined ? (w.remaining ?? "") : html`${bar((100 - left) / 100, toneOf(left))} <b class="${toneOf(left)}">${String(Math.round(100 - left))}%</b> used${expectedPct === undefined ? "" : html` <span class="muted">· ${String(Math.round(expectedPct))}% expected by now</span>`}`}</td>
<td class="num muted">${w.resetsAt === undefined ? "" : inTime(w.resetsAt, now, "resets ")}</td>
<td class="wrap muted">${w.note ?? ""}</td>
</tr>`;
}

/** "runner1 win" and "runner1" are one host to filter by. */
function hostOf(place: string): string {
  return token(place.split(" ")[0] ?? place);
}

/** Under this much left, an account counts as low for the "only low" filter (as for the alerts' default). */
const LOW = 10;

/** A state's pill tone: the words decide it, as they decide the status item's dot. */
function stateTone(r: Reading, now: number): Tone {
  const t = readingTone(r, now);
  if (t !== undefined) return t === "bad" ? "bad" : "warn";
  return r.state === STATE_WORD.on || r.state === STATE_WORD.under ? "ok" : "muted";
}

function accountRows(a: AccountView, now: number): Html {
  const r = readingOf(a, now);
  const status = a.error !== undefined
    ? pill("not read", "bad")
    : r.state !== undefined ? pill(r.state, stateTone(r, now))
    : pill(r.usedPct === undefined ? "balance" : `${String(Math.round(r.usedPct))}% used`, toneOf(a.leftPct));
  const level = a.leftPct === undefined ? "unknown" : a.leftPct < LOW ? "low" : "ok";
  const when = whenLine(r, now);
  const rate = a.burn === undefined ? "" : `${rateText(a.burn)} over the last ${duration(a.burn.spanMs)}`;
  const whenText = when === "" || a.error !== undefined ? "" : html` <span class="muted" title="${rate}">· ${when}</span>`;
  return html`<tbody data-row data-f-host="${[...new Set(a.hosts.map(hostOf))].join(" ")}" data-f-level="${level}"><tr class="acct"><td colspan="4"><b>${a.label}</b> ${a.plan === undefined ? "" : html`<span class="muted">${a.plan}</span>`} ${status}${whenText}
<span class="muted">· ${hostsText(a.hosts)}</span>
${a.error === undefined ? "" : html`<div class="err">${a.error}</div>`}</td></tr>
${a.windows.map((w) => windowCells(w, now, r.pace !== undefined && w.name === r.window ? r.expectedPct : undefined))}</tbody>`;
}

/** The panel header's subtitle. */
export function subText(m: UsageModel): string {
  return `${String(m.accounts.length)} accounts on ${String(m.hostsProbed)} hosts`;
}

/** Each tool's account on this host (else its best) in a few words, for the terminal's status line: "claude 53% used · codex 38% used". */
export function brief(m: UsageModel): string {
  const parts = TOOL_ORDER.flatMap((t) => {
    const b = hereOf(m, t) ?? bestOf(m, t);
    return b?.leftPct === undefined ? [] : [`${t} ${String(Math.round(100 - b.leftPct))}% used`];
  });
  if (m.hostErrors.length > 0) parts.push(`${String(m.hostErrors.length)} hosts not read`);
  return parts.join(" · ");
}

function recheckButton(host: string): Html {
  return actionButton("recheck", "↻", { host });
}

/** Every host read, each with a button that reads it again. */
function hostStrip(m: UsageModel): Html {
  return html`<div class="stats"><span class="muted">hosts:</span>${m.hosts.map((h) =>
    html`<span class="stat${h.error === undefined ? "" : " bad"}" title="${h.error ?? "read"}">${h.host} ${recheckButton(h.host)}</span>`)}</div>`;
}

/** The panel's contents. */
export function renderBody(m: UsageModel, now: number): Html {
  const pick = pickText(m, now);
  const best = TOOL_ORDER.filter((t) => t !== "claude").map((t) => {
    const b = bestOf(m, t);
    return b?.binding === undefined
      ? ""
      : html`<span class="stat">${TOOL_NAME[t]} <b class="${toneOf(b.leftPct)}">${String(Math.round(100 - (b.leftPct ?? 0)))}%</b> used · ${b.label} <span class="muted">${b.binding.name}</span></span>`;
  });
  const sections = TOOL_ORDER.map((tool) => {
    const accts = m.accounts.filter((a) => a.tool === tool);
    if (accts.length === 0) return "";
    return html`<section data-key="${tool}" data-f-tool="${tool}"><h2 data-collapse>${TOOL_NAME[tool]}<span class="muted">${String(accts.length)} account${accts.length === 1 ? "" : "s"}</span></h2>
<table>${accts.map((a) => accountRows(a, now))}</table></section>`;
  });
  const filters = m.accounts.length === 0 ? "" : filterBar([
    toggle("level", "low", `only under ${String(LOW)}% left`),
    choose("tool", "every tool", m.accounts.map((a) => a.tool)),
    choose("host", "every host", [...m.accounts.flatMap((a) => a.hosts.map(hostOf)), ...m.hostErrors.map((e) => token(e.host))]),
  ]);
  return html`<div class="stats">${pick === undefined ? "" : html`<span class="stat">Claude · ${pick}</span>`}<span class="muted">least used:</span>${best}</div>
${hostStrip(m)}
${filters}
${sections}
${m.hostErrors.length === 0 ? "" : html`<section data-key="hosts-not-read"><h2 data-collapse>Hosts not read</h2><table>${m.hostErrors.map((e) => html`<tr data-row data-f-host="${token(e.host)}"><td>${e.host}</td><td class="wrap err">${e.error}</td><td>${recheckButton(e.host)}</td></tr>`)}</table></section>`}
<footer>each host's own sign-ins, read on that host · expected by now: Claude paced to 5 of 7 days, Codex 7 of 7 · read ${utcClock(m.at)}</footer>`;
}

/** "alice@example.com" as "alice": the pinned line has room for a name, not an address. */
function shortLabel(label: string): string {
  const at = label.indexOf("@");
  return at > 0 ? label.slice(0, at) : label;
}

/** A window's name in a few letters: "week" as "wk", "5h" as it is, anything longer left out. */
function shortWindow(name: string | undefined): string {
  if (name === undefined) return "";
  if (/week|7.?d/i.test(name)) return "wk";
  if (/^\d+\s*h$/i.test(name.trim())) return name.trim();
  return "";
}

/**
 * The planning glance, one line: per tool the account this host uses, then the one with the most left when that is
 * another, then any other account under 10% left with its reset: "claude alice 53% used wk · team 100% used wk (resets 7h) │ codex 38% used".
 * A tool with one account needs no name.
 */
export function pinSummary(m: UsageModel, now: number): string {
  const parts: string[] = [];
  for (const tool of TOOL_ORDER) {
    const readable = m.accounts.filter((a) => a.tool === tool && a.error === undefined && a.leftPct !== undefined);
    const best = bestOf(m, tool);
    if (best?.leftPct === undefined) continue;
    const lead = hereOf(m, tool) ?? best;
    const named = readable.length > 1;
    const one = (a: AccountView, reset: boolean): string => {
      const win = shortWindow(a.binding?.name);
      const resets = reset && a.binding?.resetsAt !== undefined ? ` (resets ${until(a.binding.resetsAt, now).replace(/^in /, "")})` : "";
      return `${named ? `${mdText(shortLabel(a.label))} ` : ""}${String(Math.round(100 - (a.leftPct ?? 0)))}% used${win === "" ? "" : ` ${win}`}${resets}`;
    };
    const low = readable.filter((a) => a !== lead && a !== best && (a.leftPct ?? 100) < LOW);
    const shown = lead === best ? [one(lead, false)] : [one(lead, lead.leftPct !== undefined && lead.leftPct < LOW), one(best, false)];
    parts.push(`**${tool}** ${[...shown, ...low.map((a) => one(a, true))].join(" · ")}`);
  }
  if (m.hostErrors.length > 0) parts.push(`${String(m.hostErrors.length)} hosts not read`);
  return parts.length === 0 ? "no accounts read" : parts.join(" │ ");
}

/** A few lines of detail for the --status item's tooltip: each tool's best account, the ones running low, the hosts
 * not read. */
export function statusDetail(m: UsageModel, now: number): string[] {
  const lines = TOOL_ORDER.flatMap((t) => bestText(m, t, now) ?? []);
  const low = m.accounts.filter((a) => a.error === undefined && a.leftPct !== undefined && a.leftPct < LOW);
  for (const a of low.slice(0, 3)) {
    lines.push(`low: ${TOOL_NAME[a.tool]} ${a.label} ${a.binding === undefined ? "" : windowText(a.binding, now)}`.trimEnd());
  }
  if (low.length > 3) lines.push(`… and ${String(low.length - 3)} more low`);
  if (m.hostErrors.length > 0) lines.push(`not read: ${m.hostErrors.map((e) => e.host).join(", ")}`);
  return lines.length === 0 ? ["no accounts read"] : lines;
}
