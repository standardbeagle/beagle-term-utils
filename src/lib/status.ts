// The BeagleTerm status bar (`--status`): one short item per view, owned by the calling terminal process, which
// BeagleTerm drops when that process exits. A view sets it on each refresh and clears it when it stops.
//
//   beaglectl status set <key> <text> [--title <tooltip>] [--tone ok|warn|bad|info] [--click <command>]
//   beaglectl status clear <key>
//
// Older beaglectl builds have a `status` verb too (the terminal's cwd, git and running state) that takes no
// subcommand, so "does `status --help` exit 0" proves nothing: the verb is there only when its help names `status set`.

import type { Severity } from "./alerts.ts";
import { BEAGLECTL } from "./beaglectl.ts";
import { run } from "./proc.ts";

export type StatusTone = "ok" | "warn" | "bad" | "info";

export interface StatusItem {
  readonly text: string;
  readonly title?: string;
  readonly tone?: StatusTone;
  readonly click?: string;
}

/** Whether `beaglectl status --help` describes the status-bar verbs (and not the old terminal-status command). */
export function statusHelpSupportsSet(code: number | null, output: string): boolean {
  return code === 0 && /\bstatus set\b/.test(output);
}

/** Ask beaglectl once whether it has `status set` / `status clear`. */
export async function statusAvailable(): Promise<boolean> {
  const r = await run(BEAGLECTL, ["status", "--help"], { timeoutMs: 10_000 });
  return statusHelpSupportsSet(r.code, `${r.stdout}\n${r.stderr}`);
}

/** The status bar takes plain text on one line: no markdown, no line breaks. */
export function plainLine(markdown: string): string {
  return markdown.replace(/\*\*/g, "").replace(/\\(.)/g, "$1").replace(/\s*[\r\n]+\s*/g, " ").trim();
}

export function statusSetArgs(key: string, item: StatusItem): string[] {
  const args = ["status", "set", key, item.text];
  if (item.title !== undefined && item.title !== "") args.push("--title", item.title);
  if (item.tone !== undefined) args.push("--tone", item.tone);
  if (item.click !== undefined && item.click !== "") args.push("--click", item.click);
  return args;
}

/** Set (or replace) this terminal's status item `key`. Returns the error text, or undefined. */
export async function setStatus(key: string, item: StatusItem): Promise<string | undefined> {
  const r = await run(BEAGLECTL, statusSetArgs(key, item), { timeoutMs: 20_000 });
  return r.code === 0 ? undefined : (r.stderr.trim() || `beaglectl exited ${String(r.code)}`);
}

export async function clearStatus(key: string): Promise<void> {
  await run(BEAGLECTL, ["status", "clear", key], { timeoutMs: 10_000 });
}

/** The item's tone from what the view would raise as alerts: an error is bad, a warning warn; data the refresh could
 * not read is at least warn; otherwise ok. */
export function toneOf(severities: readonly Severity[], unreadable: boolean): StatusTone {
  if (severities.includes("error")) return "bad";
  if (severities.includes("warning") || unreadable) return "warn";
  return "ok";
}

/** `--status-width` presets: how much of a view the status item shows. NORMAL fits BeagleTerm's 80-character item. */
export const NARROW = 0;
export const NORMAL = 80;
export const WIDE = Number.POSITIVE_INFINITY;

/** `--status-width`: narrow, normal, wide, or a number of characters (at least 20). */
export function parseStatusWidth(v: string): number | Error {
  if (v === "narrow") return NARROW;
  if (v === "normal") return NORMAL;
  if (v === "wide") return WIDE;
  const n = Number(v);
  return v.trim() !== "" && Number.isInteger(n) && n >= 20
    ? n
    : new Error("--status-width takes narrow, normal, wide or a number of characters (at least 20)");
}

const RANK: Readonly<Record<StatusTone, number>> = { ok: 0, info: 0, warn: 1, bad: 2 };

/** The worse of two tones. */
export function worseTone(a: StatusTone, b: StatusTone | undefined): StatusTone {
  return b !== undefined && RANK[b] > RANK[a] ? b : a;
}
