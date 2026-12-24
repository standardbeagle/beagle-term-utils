// The --status item's tooltip: what the one line cannot hold, laid out for reading.
//
// BeagleTerm shows it as the button's native `title` (StatusItems.svelte), under the item's own text and above "Click
// to run in a new terminal: …". What reaches it is the daemon's `StatusItemText.Title`: line breaks and blank lines
// kept, every run of whitespace on a line collapsed and leading whitespace dropped, the whole cut at MAX_TITLE
// characters. A native tooltip has no bold, colour or size, so the hierarchy is made of lines:
//
//   ✻ Claude alice · max 20x · hub (here), box1          the account this host uses, as a heading
//   Over pace: 86% used, 44% expected by now             one status line
//   Empty ~Mon 20:14 (in ~4h), 5d before reset …        one detail line: when, and the rate
//
//   Other accounts                                       then one line each, most worrying first
//   ✻ bob: on pace · 96% used · lasts to reset Tue 00:00
//   …
//   Expected by now: Claude's week budgeted over 5 of its 7 days, Codex's over all 7.
//
// Every word comes from words.ts, the vocabulary the item, `ai-usage pace`, the alert and the table share.

import { dayClockZone } from "../lib/formats.ts";
import { TOOL_NAME, TOOL_ORDER, type UsageModel } from "./model.ts";
import { claudeTogether, paceReport } from "./pace.ts";
import { ICON, PROVIDER, textWidth } from "./status-line.ts";
import { awayBrief, blockedWords, leadOf, LEGEND, ordered, pickState, type Reading, rateWords, roomText, shortName, togetherShort, usedLine, whenLine, whenShort } from "./words.ts";

export const WRAP = 72;
/** The daemon's tooltip bound (StatusItemText.MaxTitleChars), in UTF-16 units as both sides count. */
export const MAX_TITLE = 500;

/** `text` broken at spaces into lines of at most `width`. */
export function wrap(text: string, width: number = WRAP): string[] {
  const words = text.split(" ").filter((w) => w !== "");
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    const next = line === "" ? w : `${line} ${w}`;
    if (textWidth(next) > width && line !== "") {
      lines.push(line);
      line = w;
    } else {
      line = next;
    }
  }
  if (line !== "") lines.push(line);
  return lines;
}

/** "hub (here), box1" — where it is signed in, this host marked. */
export function placesText(r: Reading, here: string | undefined, max = 3): string {
  const hosts = [...new Set(r.account.hosts.map((h) => h.split(" ")[0] ?? h))];
  const sorted = [...hosts.filter((h) => h === here), ...hosts.filter((h) => h !== here)];
  const shown = sorted.slice(0, max).map((h) => (h === here ? `${h} (here)` : h));
  return `${shown.join(", ")}${sorted.length > max ? ` +${String(sorted.length - max)}` : ""}`;
}

/** The lead account's block: heading, status line, detail line. */
export function leadBlock(r: Reading, now: number, here: string | undefined): string[] {
  const a = r.account;
  const heading = `${ICON[a.tool]} ${TOOL_NAME[a.tool]} ${shortName(a.label)}${a.plan === undefined ? "" : ` · ${a.plan}`} · ${placesText(r, here)}`;
  if (r.error !== undefined) return [heading, `Not read: ${r.error}`];
  const used = usedLine(r);
  const status = [r.state === undefined ? used : `${r.state}${used === "" ? "" : ` · ${used}`}`, rateWords(r)]
    .filter((x) => x !== undefined && x !== "").join(" · ");
  const detail = [whenLine(r, now), blockedWords(r, now)].filter((x) => x !== undefined && x !== "").join(" · ");
  return [heading, status, ...(detail === "" ? [] : [detail])];
}

/** Another account as who and what: "✻ Claude bob (use next)" and "on pace · 96% used (4% left) · resets in ~8h". */
export function otherParts(r: Reading, now: number, next = false): { who: string; what: string } {
  const a = r.account;
  const who = `${ICON[a.tool]} ${PROVIDER[a.tool]} ${shortName(a.label)}${next ? " (use next)" : ""}`;
  if (r.away !== undefined) return { who, what: r.away };
  if (r.error !== undefined) return { who, what: "not read" };
  if (r.usedPct === undefined) return { who, what: "no usage reported" };
  const window = r.pace === undefined && r.window !== undefined ? ` (${r.window})` : "";
  const room = next ? roomText(r.usedPct) : "";
  const parts = [next ? pickState(r) : r.state, `${String(Math.round(r.usedPct))}% used${room}${window}`, whenShort(r, now)];
  return { who, what: parts.filter((x) => x !== undefined).join(" · ") };
}

/** Another account in one line: "✻ Claude bob (use next) · on pace · 96% used (4% left) · resets in ~8h". */
export function otherLine(r: Reading, now: number, next = false): string {
  const { who, what } = otherParts(r, now, next);
  return `${who} · ${what}`;
}

/** The other accounts, the one `ai-usage pace` would use next first, then the most worrying. */
export function othersOf(m: UsageModel, now: number, lead: Reading | undefined): { r: Reading; next: boolean }[] {
  const rank = (r: Reading): number => TOOL_ORDER.indexOf(r.account.tool);
  const rest = ordered(m, now, lead).filter((r) => r.account.id !== lead?.account.id).sort((x, y) => rank(x) - rank(y));
  const pick = paceReport(m, now).pick;
  const first = pick === lead?.account.id ? undefined : rest.find((r) => r.account.id === pick);
  return [...(first === undefined ? [] : [{ r: first, next: true }]), ...rest.filter((r) => r !== first).map((r) => ({ r, next: false }))];
}

/** The accounts always listed (config claudeAccounts) before the others, the order kept otherwise. */
export function declaredFirst<T extends { readonly r: Reading }>(rows: readonly T[]): T[] {
  return [...rows.filter(({ r }) => r.account.declared === true), ...rows.filter(({ r }) => r.account.declared !== true)];
}

/** How much of the tooltip is said: what makes it shorter, least missed first, until it fits. */
interface Room {
  /** Other accounts left out, from the end; the ones always listed never are. */
  readonly drop: number;
  /** Then even those left out, from the end and the ones without a live reading first: only for what cannot fit otherwise. */
  readonly cut?: number;
  /** Hosts not read by count, not by name. */
  readonly hostCount?: boolean;
  /** Accounts without a live reading said, beside the ones always listed. */
  readonly away: number;
  /** Their short form: "97% used ~6h ago · resets Fri 06:00". */
  readonly brief: boolean;
  readonly together: boolean;
  readonly legend: boolean;
}

export function statusTooltip(m: UsageModel, now: number, max: number = MAX_TITLE): string {
  const lead = leadOf(m, now);
  const all = othersOf(m, now, lead);
  const rest = all.filter(({ r }) => r.away === undefined);
  const always = ({ r }: { readonly r: Reading }): boolean => r.account.declared === true;
  // Rows cut to fit are counted, but the accounts without a live reading are what is otherwise missed: the last read
  // first, and at most two are said beside the ones always listed.
  const away = declaredFirst(all.filter(({ r }) => r.away !== undefined).sort((a, b) => (b.r.account.away?.readAt ?? 0) - (a.r.account.away?.readAt ?? 0)));
  const declaredAway = away.filter(always).length;
  const paced = lead?.pace !== undefined || rest.some(({ r }) => r.pace !== undefined && r.usedPct !== undefined);
  const failed = m.hostErrors.length;
  const notRead = (count: boolean): string =>
    failed === 0 ? "" : ` · ${count ? `${String(failed)} host${failed === 1 ? "" : "s"}` : m.hostErrors.map((e) => e.host).join(", ")} not read`;
  const together = claudeTogether(m, now);
  const head = lead === undefined ? ["No account read"] : leadBlock(lead, now, m.here);
  const render = (room: Room): string => {
    let left = room.drop;
    const cutAway = Math.min(room.cut ?? 0, declaredAway);
    let cutLive = (room.cut ?? 0) - cutAway;
    const shown = [...rest].reverse().filter((x) => (always(x) ? cutLive-- <= 0 : left-- <= 0)).reverse();
    const blocks = [head.flatMap((l) => wrap(l)).join("\n")];
    if (shown.length > 0) blocks.push(["Other accounts", ...shown.flatMap(({ r, next }) => wrap(otherLine(r, now, next)))].join("\n"));
    const awaySaid = declaredAway - cutAway + room.away;
    const said = away.slice(0, awaySaid).map(({ r }) => (room.brief ? `${otherParts(r, now).who} · ${awayBrief(r.account, now)}` : otherLine(r, now)));
    if (away.length > awaySaid) said.push(`+${String(away.length - awaySaid)} more without a live reading`);
    if (said.length > 0) blocks.push(said.flatMap((l) => wrap(l)).join("\n"));
    const cut = rest.length - shown.length;
    blocks.push([
      ...(room.together && together !== undefined && together.count >= 2 ? [togetherShort(together, now)] : []),
      ...(room.legend && paced ? [LEGEND] : []),
      `as of ${dayClockZone(m.at, now)}${notRead(room.hostCount === true)}${cut > 0 ? ` · +${String(cut)} more in the table` : ""}`,
    ].flatMap((l) => wrap(l)).join("\n"));
    return blocks.join("\n\n");
  };
  const droppable = rest.filter((x) => !always(x)).length;
  const most = Math.min(away.length - declaredAway, 2);
  const rooms: Room[] = [];
  for (let drop = 0; drop <= droppable; drop++) {
    for (const brief of declaredAway > 0 ? [false, true] : [false]) rooms.push({ drop, away: most, brief, together: true, legend: true });
  }
  const least = { drop: droppable, brief: declaredAway > 0 };
  for (let k = most - 1; k >= 0; k--) rooms.push({ ...least, away: k, together: true, legend: true });
  rooms.push({ ...least, away: 0, together: true, legend: false }, { ...least, away: 0, together: false, legend: false });
  const bare = { ...least, away: 0, together: false, legend: false, hostCount: true };
  for (let cut = 0; cut <= all.length - droppable; cut++) rooms.push({ ...bare, cut });
  let text = "";
  for (const room of rooms) {
    text = render(room);
    if (text.length <= max) return text;
  }
  return `${text.slice(0, max - 1)}…`;
}
