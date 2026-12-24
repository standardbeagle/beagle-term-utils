// The --status item's text, in the room the BeagleTerm status bar gives it: one item is cut at 260 px (about 40
// characters) with an ellipsis, so the default line is one account — the one this host's terminals use — and says the
// three things a glance needs: which account, how much of it is used against what the budget expects by now, and when
// it runs empty.
//
//   narrow   "✻ alice 86% used · empty in ~4h"          (no bar)
//   normal   "✻ alice ▰▰▰┃▰▰▱ 86% used · empty in ~4h"   (the default; one account)
//   wide     every account, the lead first, then the ones in config claudeAccounts, then the most worrying
//   <n>      as many as fit in n characters
//
// The bar and the number are the same quantity, what is USED; ┃ is where the budget puts use by now (words.ts), so fill
// past the mark is over pace. With no projection the state word stands in for the time: "on pace", "under pace",
// "empty". The full detail is in the tooltip (tooltip.ts) and the table its click opens.

import { NARROW, NORMAL, WIDE } from "../lib/status.ts";
import type { StatusTone } from "../lib/status.ts";
import type { UsageModel } from "./model.ts";
import type { Tool } from "./probe.ts";
import { awayShort, emptyIn, leadOf, ordered, type Reading, shortName, STATE_WORD, usedBar, usedText } from "./words.ts";

/** The provider's one word, for a line that has room for one (Claude is the default and goes unnamed in the item). */
export const PROVIDER: Readonly<Record<Tool, string>> = { claude: "Claude", codex: "Codex", agy: "agy", opencode: "opencode" };

/** One glyph per provider, single-width text (not emoji), so the item stays one line at the bar's font. */
export const ICON: Readonly<Record<Tool, string>> = { claude: "✻", codex: "◎", agy: "◆", opencode: "◇" };

/** What one item holds before BeagleTerm cuts it: 260 px less its padding and dot, about 238 px of text, which a
 * 41-character line of this vocabulary fits (measured). Past it the bar goes first, then the name is shortened. */
export const ITEM_CHARS = 41;

const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

/** How many characters a line takes: graphemes, so an icon counts once. */
export function textWidth(s: string): number {
  return Array.from(segmenter.segment(s)).length;
}

/** "empty in ~4h" when it is projected to run empty before its reset, else the state word ("on pace", "empty"). */
export function outlook(r: Reading, now: number): string | undefined {
  return emptyIn(r, now) ?? r.state;
}

/** One account: "✻ alice ▰▰▰┃▰▰▱ 86% used · empty in ~4h". Without the bar: "✻ alice 86% used · empty in ~4h". A
 * window that is not the week (an unpaced pool) is named: "◇ zai 12% used (5h)". */
export function segment(r: Reading, now: number, withBar = true): string {
  const a = r.account;
  const name = ` ${a.tool === "claude" ? "" : `${PROVIDER[a.tool]} `}${shortName(a.label)}`;
  if (r.away !== undefined) return `${ICON[a.tool]}${name} ${awayShort(a, now)}`;
  if (r.usedPct === undefined) return `${ICON[a.tool]}${name} ${r.error === undefined ? "no usage reported" : "not read"}`;
  const says = outlook(r, now);
  const window = r.pace === undefined && r.window !== undefined ? ` (${r.window})` : "";
  const bar = withBar ? ` ${usedBar(r.usedPct, r.expectedPct)}` : "";
  return `${ICON[a.tool]}${name}${bar} ${usedText(r.usedPct)}${window}${says === undefined ? "" : ` · ${says}`}`;
}

/** The lead in `room` characters: the name is shortened first (to three letters and "…"), then the bar goes — never the
 * words. The bar is what was asked for at a glance; a name stays recognisable from its start. */
export function fitted(r: Reading, now: number, room: number, withBar: boolean): string {
  const name = shortName(r.account.label);
  const shortened = (bar: boolean): string => {
    const full = segment(r, now, bar);
    const over = textWidth(full) - room;
    if (over <= 0) return full;
    const keep = Math.max(3, textWidth(name) - over - 1);
    return keep >= textWidth(name) ? full : full.replace(` ${name} `, ` ${Array.from(name).slice(0, keep).join("")}… `);
  };
  if (withBar) {
    const kept = shortened(true);
    if (textWidth(kept) <= room) return kept;
  }
  return shortened(false);
}

/** The accounts a line can show, in order: the lead, then the ones always listed (config claudeAccounts), then the
 * others, each group the most worrying first. */
export function lineReadings(m: UsageModel, now: number, lead: Reading | undefined): Reading[] {
  const all = ordered(m, now, lead).filter((r) => r.usedPct !== undefined || r.away !== undefined);
  const group = (r: Reading): number => (r.account.id === lead?.account.id ? 0 : r.account.declared === true ? 1 : 2);
  return [0, 1, 2].flatMap((g) => all.filter((r) => group(r) === g));
}

/** The status item's text for `width` (NARROW, NORMAL, WIDE or a number of characters). */
export function statusText(m: UsageModel, now: number, width: number): string {
  const lead = leadOf(m, now);
  const shown = lineReadings(m, now, lead);
  // Without a lead (it is a live one with a pace), any live number before a last reading, and that before "never read".
  const first = lead ?? shown.find((r) => r.away === undefined) ?? shown.find((r) => r.usedPct !== undefined) ?? shown[0];
  if (first === undefined) {
    const n = m.hostErrors.length;
    return n > 0 ? `${String(n)} host${n === 1 ? "" : "s"} not read` : "no accounts read";
  }
  if (width === NARROW) return fitted(first, now, ITEM_CHARS, false);
  if (width === NORMAL) return fitted(first, now, ITEM_CHARS, true);
  const rest = shown.map((r) => segment(r, now));
  const unread = m.hostErrors.length === 0 ? "" : `   (${String(m.hostErrors.length)} host${m.hostErrors.length === 1 ? "" : "s"} not read)`;
  if (width === WIDE) return rest.join("   ") + unread;
  let line = rest[0] ?? "";
  for (const s of rest.slice(1)) {
    if (textWidth(`${line}   ${s}`) > width) break;
    line = `${line}   ${s}`;
  }
  return line;
}

/** Projected empty this soon is red: there is no time left to move work calmly. */
export const SOON_MS = 6 * 3_600_000;

/** A reading's tone: bad when empty or projected empty within six hours, warn when over pace or projected empty before
 * its reset; undefined when it is fine. */
export function readingTone(r: Reading, now: number): StatusTone | undefined {
  if (r.usedPct === undefined) return undefined;
  if (r.state === STATE_WORD.empty || (r.emptyAt !== undefined && r.emptyAt - now <= SOON_MS)) return "bad";
  if (r.state === STATE_WORD.over || r.emptyAt !== undefined) return "warn";
  return undefined;
}

/** The item's dot: the account it shows, so the colour and the words agree. Another account's trouble is in the
 * tooltip and the alerts, not on this account's dot. */
export function statusTone(m: UsageModel, now: number): StatusTone | undefined {
  const lead = leadOf(m, now);
  return lead === undefined ? (m.hostErrors.length > 0 ? "warn" : undefined) : readingTone(lead, now);
}
