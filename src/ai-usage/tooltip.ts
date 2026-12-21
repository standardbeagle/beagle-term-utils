// The --status item's tooltip: what the one line cannot hold, laid out for reading.
//
// BeagleTerm shows it as the button's native `title` (StatusItems.svelte), under the item's own text and above "Click
// to run in a new terminal: …". What reaches it is the daemon's `StatusItemText.Title`: line breaks and blank lines
// kept, but every run of whitespace on a line collapsed and leading whitespace dropped (no-break spaces included), and
// the whole cut at MAX_TITLE characters. A native tooltip has no bold or colour either. So the hierarchy is made of what
// survives: a one-line summary, then one block per account (worst first) whose heading carries the provider icon and
// whose detail lines hang off a "│" rule, blank lines between blocks, every line wrapped at WRAP by us. Blocks that do
// not fit the budget are counted in a last line instead of being cut mid-line by the daemon.

import { etaText, rateText } from "./burn.ts";
import { leftOf, TOOL_NAME, type AccountView, type UsageModel } from "./model.ts";
import type { UsageWindow } from "./probe.ts";
import { ICON, textWidth, usageBar, worstFirst } from "./status-line.ts";
import { until } from "../lib/time.ts";

export const WRAP = 60;
/** The daemon's tooltip bound (StatusItemText.MaxTitleChars), in UTF-16 units as both sides count. */
export const MAX_TITLE = 500;
const RULE = "│ ";
/** Under this much left an account is "low", as for the alerts' default. */
const LOW = 10;

/** `text` broken at spaces into lines of at most `width`; a continuation keeps the line's "│ " rule. */
export function wrap(text: string, width: number = WRAP): string[] {
  const lead = text.startsWith(RULE) ? RULE : "";
  const words = text.slice(lead.length).split(" ").filter((w) => w !== "");
  const lines: string[] = [];
  let line = lead;
  for (const w of words) {
    const next = line === lead ? `${lead}${w}` : `${line} ${w}`;
    if (textWidth(next) > width && line !== lead) {
      lines.push(line);
      line = `${lead}${w}`;
    } else {
      line = next;
    }
  }
  if (line !== lead) lines.push(line);
  return lines;
}

function windowLine(w: UsageWindow, now: number): string {
  const left = leftOf(w);
  const parts = [left === undefined ? w.name : `${w.name} ${usageBar(left)} ${String(Math.round(left))}% left`];
  if (w.remaining !== undefined) parts.push(w.remaining);
  if (w.resetsAt !== undefined) parts.push(`resets ${until(w.resetsAt, now)}`);
  return `${RULE}${parts.join(" · ")}`;
}

function accountBlock(a: AccountView, now: number): string[] {
  const lines = [`${ICON[a.tool]} ${TOOL_NAME[a.tool]} · ${a.label}${a.plan === undefined ? "" : ` (${a.plan})`}`];
  if (a.error !== undefined) {
    lines.push(`${RULE}! ${a.error}`);
    return lines;
  }
  for (const w of a.windows) lines.push(windowLine(w, now));
  const eta = etaText(a.burn, now);
  if (eta !== "" && a.burn !== undefined && (a.leftPct ?? 0) > 0) {
    const rate = rateText(a.burn);
    lines.push(`${RULE}${eta}${rate === eta ? "" : ` · ${rate}`}`);
  }
  return lines;
}

/** "10 accounts on 7 hosts · 2 low · 1 runs out before its reset", then "1 host not read" when that will not fit. */
/** The summary's parts: "10 accounts on 7 hosts", "2 low", "1 runs out before its reset", "1 host not read". */
export function summaryParts(m: UsageModel): string[] {
  const readable = m.accounts.filter((a) => a.error === undefined && a.leftPct !== undefined);
  const low = readable.filter((a) => (a.leftPct ?? 100) < LOW).length;
  const out = readable.filter((a) => a.burn?.verdict === "out" && (a.leftPct ?? 0) > 0).length;
  const parts = [`${String(m.accounts.length)} account${m.accounts.length === 1 ? "" : "s"} on ${String(m.hostsProbed)} host${m.hostsProbed === 1 ? "" : "s"}`];
  if (low > 0) parts.push(`${String(low)} low`);
  if (out > 0) parts.push(`${String(out)} run${out === 1 ? "s" : ""} out before ${out === 1 ? "its" : "their"} reset`);
  if (m.hostErrors.length > 0) parts.push(`${String(m.hostErrors.length)} host${m.hostErrors.length === 1 ? "" : "s"} not read`);
  return parts;
}

export function summaryLine(m: UsageModel): string {
  const parts = summaryParts(m);
  // Broken between parts, never inside one.
  const lines: string[] = [];
  for (const p of parts) {
    const last = lines.at(-1);
    if (last !== undefined && textWidth(`${last} · ${p}`) <= WRAP) lines[lines.length - 1] = `${last} · ${p}`;
    else lines.push(p);
  }
  return lines.join("\n");
}

export function statusTooltip(m: UsageModel, now: number, max: number = MAX_TITLE): string {
  const readable = worstFirst(m.accounts.filter((a) => a.error === undefined && a.leftPct !== undefined));
  const rest = m.accounts.filter((a) => !readable.includes(a));
  const blocks = [...readable, ...rest].map((a) => accountBlock(a, now));
  if (m.hostErrors.length > 0) blocks.push(["Not read", ...m.hostErrors.map((e) => `${RULE}${e.host}: ${e.error}`)]);
  const texts = blocks.map((b) => b.flatMap((l) => wrap(l)).join("\n"));
  let out = summaryLine(m);
  for (const [i, t] of texts.entries()) {
    const left = texts.length - i - 1;
    const more = left === 0 ? "" : `\n\n+${String(left)} more · click for the full table`;
    const fits = (out + "\n\n" + t + more).length <= max;
    if (!fits) return `${out}\n\n+${String(texts.length - i)} more · click for the full table`;
    out += `\n\n${t}`;
  }
  return out;
}
