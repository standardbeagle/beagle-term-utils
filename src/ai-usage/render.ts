import { mdText } from "../lib/pin.ts";
import { type Html, type Tone } from "../lib/html.ts";
import { dayClockZone, localInstants } from "../lib/formats.ts";
import { until } from "../lib/time.ts";
import { isGone } from "./away.ts";
import { type AccountView, leftOf, TOOL_NAME, TOOL_ORDER, type UsageModel } from "./model.ts";
import { anyRead, claudeTogether, paceReport } from "./pace.ts";
import type { Tool, UsageWindow } from "./probe.ts";
import { readConfig } from "../lib/config.ts";
import { onPath, SWITCH_COMMAND } from "./act.ts";
import { readNotes } from "./notes.ts";
import { renderPanel } from "./panel.ts";
import { AWAY_WORD, awayLine, awayShort, awayWhy, errorWords, heldLine, inRough, LEGEND, pickState, readingOf, type Reading, shortName, togetherLine, usedBar, usedLine, waitWords, whenLine } from "./words.ts";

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
  if (a === undefined) return r.accounts.some((p) => p.tool === "claude") ? (anyRead(r) ? "no Claude account has room under its pace" : "no Claude account has a live reading") : undefined;
  const f = readingOf(a, now);
  return `${r.pick === undefined ? "if one must start" : "use"} ${shortName(a.label)} · ${[pickState(f), usedLine(f, r.pick !== undefined), whenLine(f, now)].filter((x) => x !== undefined && x !== "").join(" · ")}`;
}

/** One account's state and when, for the table: "over pace · 86% used, 44% expected by now · empty ~Mon 20:14 (in ~4h), …". */
export function readingText(r: Reading, now: number): string {
  return [r.state, usedLine(r), whenLine(r, now)].filter((x) => x !== undefined && x !== "").join(" · ");
}

export function renderText(m: UsageModel, now: number): string {
  const lines = [`AI usage · read ${dayClockZone(m.at, now)} — ${String(m.accounts.filter((a) => !isGone(a)).length)} accounts on ${String(m.hostsProbed)} hosts`];
  const pick = pickText(m, now);
  if (pick !== undefined) lines.push(`Claude · ${pick}`);
  const together = claudeTogether(m, now);
  if (together !== undefined) lines.push(togetherLine(together, now));
  const wait = waitWords(m, now);
  if (wait !== undefined) lines.push(`Claude · ${wait}`);
  for (const tool of TOOL_ORDER) {
    const accts = m.accounts.filter((a) => a.tool === tool);
    if (accts.length === 0) continue;
    lines.push("", `▸ ${TOOL_NAME[tool]}`);
    for (const a of accts) {
      const r = readingOf(a, now);
      const said = readingText(r, now);
      lines.push(`  ${a.label}${a.plan === undefined ? "" : ` [${a.plan}]`} — ${isGone(a) ? awayWhy(a) : hostsText(a.hosts)}`);
      if (r.away !== undefined) {
        lines.push(`      ${r.away}`);
        if (a.error !== undefined) lines.push(`      ! ${localInstants(errorWords(a.error), now)}`);
        continue;
      }
      if (a.error !== undefined) lines.push(`      ! ${localInstants(errorWords(a.error), now)}`);
      else if (r.pace !== undefined && said !== "") lines.push(`      ${said}`);
      const held = heldLine(a, now);
      if (held !== undefined) lines.push(`      ${held}`);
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
  if (together !== undefined || m.accounts.some((a) => readingOf(a, now).expectedPct !== undefined)) lines.push("", LEGEND);
  return lines.join("\n");
}

/** Under this much left an account counts as low (the panel's filter and the alerts' default). */
const LOW = 10;

/** The panel header's subtitle. */
export function subText(m: UsageModel): string {
  const unread = m.accounts.filter((a) => !isGone(a) && (a.error !== undefined || a.away !== undefined)).length;
  const read = m.hosts.filter((h) => h.error === undefined).length;
  const away = m.accounts.filter(isGone).length;
  return `${String(m.accounts.length - unread - away)} accounts on ${String(read)} hosts${away === 0 ? "" : ` · ${String(away)} ${AWAY_WORD}`}${unread === 0 ? "" : ` · ${String(unread)} accounts not read`}`;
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

/** The panel's contents (panel.ts), with what only this host knows: the account notes, the part-time hosts, and
 * whether claude-switch is here. Read once per render: small local files. */
export function renderBody(m: UsageModel, now: number): Html {
  return renderPanel(m, now, { notes: readNotes(), partTime: readConfig().partTime, canSwitch: onPath(SWITCH_COMMAND) });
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
  const away = m.accounts.filter((a) => a.away !== undefined);
  if (away.length > 0) parts.push(`no live reading: ${away.map((a) => `${mdText(shortLabel(a.label))} ${awayShort(a, now)}`).join(", ")}`);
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
  for (const a of m.accounts.filter((x) => x.away !== undefined)) lines.push(`${TOOL_NAME[a.tool]} ${a.label}: ${awayLine(a, now)}`);
  if (m.hostErrors.length > 0) lines.push(`not read: ${m.hostErrors.map((e) => e.host).join(", ")}`);
  return lines.length === 0 ? ["no accounts read"] : lines;
}
