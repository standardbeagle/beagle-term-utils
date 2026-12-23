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
//   ✻ bob: on pace · 96% used · lasts to reset Tue 00:00Z
//   …
//   Expected by now: Claude's week budgeted over 5 of its 7 days, Codex's over all 7.
//
// Every word comes from words.ts, the vocabulary the item, `ai-usage pace`, the alert and the table share.

import { dayClockZone } from "../lib/formats.ts";
import { TOOL_NAME, TOOL_ORDER, type UsageModel } from "./model.ts";
import { claudeTogether, paceReport } from "./pace.ts";
import { ICON, PROVIDER, textWidth } from "./status-line.ts";
import { blockedWords, leadOf, LEGEND, ordered, pickState, type Reading, rateWords, roomText, shortName, togetherShort, usedLine, whenLine, whenShort } from "./words.ts";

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
  if (r.error !== undefined) return { who, what: "not read" };
  if (r.away !== undefined) return { who, what: r.away };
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

export function statusTooltip(m: UsageModel, now: number, max: number = MAX_TITLE): string {
  const lead = leadOf(m, now);
  const others0 = othersOf(m, now, lead);
  const rest = others0.filter(({ r }) => r.away === undefined);
  // The accounts signed in nowhere are not among the rows cut to fit: they are what is otherwise missed.
  // The last read first; at most two are said, the rest counted.
  const away = others0.filter(({ r }) => r.away !== undefined)
    .sort((a, b) => (b.r.account.away?.readAt ?? 0) - (a.r.account.away?.readAt ?? 0)).map(({ r }) => otherLine(r, now));
  const paced = (lead?.pace !== undefined ? 1 : 0) + rest.filter(({ r }) => r.pace !== undefined && r.usedPct !== undefined).length > 0;
  const notRead = m.hostErrors.length === 0 ? "" : ` · ${m.hostErrors.map((e) => e.host).join(", ")} not read`;
  const together = claudeTogether(m, now);
  const more = (left: number): string => (left > 0 ? ` · +${String(left)} more in the table` : "");
  const tail = (left: number): string[] => [...(together === undefined || together.count < 2 ? [] : [togetherShort(together, now)]), ...(paced ? [LEGEND] : []), `as of ${dayClockZone(m.at, now)}${notRead}${more(left)}`];
  const head = lead === undefined ? ["No account read"] : leadBlock(lead, now, m.here);
  const others = rest.map(({ r, next }) => otherLine(r, now, next));
  const render = (n: number, k: number): string => {
    const shown = others.slice(0, n);
    const blocks = [head.flatMap((l) => wrap(l)).join("\n")];
    if (shown.length > 0) blocks.push(["Other accounts", ...shown.flatMap((l) => wrap(l))].join("\n"));
    const said = away.slice(0, k);
    if (away.length > k) said.push(`+${String(away.length - k)} more not signed in`);
    if (said.length > 0) blocks.push(said.flatMap((l) => wrap(l)).join("\n"));
    const t = tail(others.length - n);
    if (t.length > 0) blocks.push(t.flatMap((l) => wrap(l)).join("\n"));
    return blocks.join("\n\n");
  };
  const most = Math.min(away.length, 2);
  for (let n = others.length; n > 0; n--) {
    const t = render(n, most);
    if (t.length <= max) return t;
  }
  for (let k = most; k > 0; k--) {
    const t = render(0, k);
    if (t.length <= max) return t;
  }
  return render(0, 0);
}
