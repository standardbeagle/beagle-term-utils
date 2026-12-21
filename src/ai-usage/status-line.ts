// The --status item's text, sized to the room it has (--status-width): per account a provider icon, a usage bar of
// its tightest window, what is left, and when it runs out at its current rate (burn.ts). Plain text, one line.
//
//   narrow   the worst account only:            "✻▰▰▰▰▱ 14% out in ~3h"
//   normal   as many as fit in 80 characters, worst first, then "+N" for the rest (the default)
//   wide     every account, "ok to reset" where the rate is known to be safe
//   <n>      as many as fit in n characters
//
// Worst first: used up, then the soonest to run out before its reset, then the least left. The full detail is in the
// item's tooltip and the panel its click opens.

import { NARROW, WIDE } from "../lib/status.ts";
import { etaText } from "./burn.ts";
import type { AccountView, UsageModel } from "./model.ts";
import type { Tool } from "./probe.ts";

/** One glyph per provider, single-width text (not emoji), so the item stays one line at the bar's font. */
export const ICON: Readonly<Record<Tool, string>> = { claude: "✻", codex: "◎", agy: "◆", opencode: "◇" };

/** What the status item adds around the text: "↻ " while refreshing and " · 11:20" (pin.ts pinLine). */
const CHROME = 10;
const BAR_CELLS = 5;

/** The share of the window used, in five cells: ▰▰▰▱▱ is about 60% used. */
export function usageBar(leftPct: number): string {
  const used = Math.max(0, Math.min(100, 100 - leftPct));
  const k = Math.round((used / 100) * BAR_CELLS);
  return "▰".repeat(k) + "▱".repeat(BAR_CELLS - k);
}

function readable(m: UsageModel): AccountView[] {
  return m.accounts.filter((a) => a.error === undefined && a.leftPct !== undefined);
}

/** Worst first: used up, then running out before its reset (soonest first), then least left. */
export function worstFirst(accounts: readonly AccountView[]): AccountView[] {
  const rank = (a: AccountView): [number, number] => {
    const left = a.leftPct ?? 100;
    if (left <= 0) return [0, 0];
    if (a.burn?.verdict === "out") return [1, a.burn.outAt ?? 0];
    return [2, left];
  };
  return [...accounts].sort((a, b) => {
    const [ra, ka] = rank(a);
    const [rb, kb] = rank(b);
    return ra - rb || ka - kb;
  });
}

function shortLabel(label: string): string {
  const at = label.indexOf("@");
  return at > 0 ? label.slice(0, at) : label;
}

function segment(a: AccountView, named: boolean, now: number, wide: boolean): string {
  const left = Math.round(a.leftPct ?? 0);
  const eta = etaText(a.burn, now);
  const shownEta = eta === "" || (a.burn?.verdict === "ok" && !wide) || left <= 0 ? "" : ` ${eta}`;
  return `${ICON[a.tool]} ${named ? `${shortLabel(a.label)} ` : ""}${usageBar(left)} ${String(left)}%${shownEta}`;
}

const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

/** How many characters a line takes: graphemes, so an icon counts once. */
export function textWidth(s: string): number {
  return Array.from(segmenter.segment(s)).length;
}

/** The status item's text for `width` (NARROW, NORMAL, WIDE or a number of characters). */
export function statusText(m: UsageModel, now: number, width: number): string {
  const accounts = worstFirst(readable(m));
  const worst = accounts[0];
  if (worst === undefined) return m.hostErrors.length > 0 ? `⚠ ${String(m.hostErrors.length)} hosts not read` : "no accounts read";
  const perTool = new Map<Tool, number>();
  for (const a of accounts) perTool.set(a.tool, (perTool.get(a.tool) ?? 0) + 1);
  const named = (a: AccountView): boolean => (perTool.get(a.tool) ?? 0) > 1;
  if (width === NARROW) {
    const eta = etaText(worst.burn, now);
    const left = Math.round(worst.leftPct ?? 0);
    return `${ICON[worst.tool]}${usageBar(left)} ${String(left)}%${eta === "" || worst.burn?.verdict === "ok" || left <= 0 ? "" : ` ${eta}`}`;
  }
  const wide = width === WIDE;
  const segs = accounts.map((a) => segment(a, named(a), now, wide));
  const errors = m.hostErrors.length > 0 ? ` ⚠${String(m.hostErrors.length)}` : "";
  if (wide) return segs.join(" │ ") + errors;
  const budget = width - CHROME;
  let line = segs[0] ?? "";
  let shown = 1;
  for (const s of segs.slice(1)) {
    const rest = segs.length - shown - 1;
    const tail = rest > 0 ? ` +${String(rest)}` : "";
    if (textWidth(`${line} │ ${s}${tail}${errors}`) > budget) break;
    line = `${line} │ ${s}`;
    shown += 1;
  }
  const more = segs.length - shown;
  return `${line}${more > 0 ? ` +${String(more)}` : ""}${errors}`;
}

/** The tone the rates call for: bad when an account runs out within the hour before its reset, warn when one runs out
 * before its reset at all; undefined when no rate says anything (the alerts decide). */
export function burnTone(m: UsageModel, now: number): "warn" | "bad" | undefined {
  let tone: "warn" | "bad" | undefined;
  for (const a of readable(m)) {
    if (a.burn?.verdict !== "out" || (a.leftPct ?? 0) <= 0) continue;
    if ((a.burn.outAt ?? now) - now <= 3_600_000) return "bad";
    tone = "warn";
  }
  return tone;
}

/** Tooltip lines for the accounts that run out before their reset: "runs out: Claude alice in ~3h (9%/h)". */
export function etaDetail(m: UsageModel, now: number): string[] {
  return worstFirst(readable(m))
    .filter((a) => a.burn?.verdict === "out" && (a.leftPct ?? 0) > 0)
    .map((a) => `runs out: ${a.tool} ${a.label} ${etaText(a.burn, now).replace(/^out /, "")} (${String(Math.round(a.burn?.pctPerHour ?? 0))}%/h)`);
}
