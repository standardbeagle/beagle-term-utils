// What a watching view tells its panel about itself, and when it posts. Pure: view.ts feeds it the clock.
//
// The panel is a frame whose `html` never changes (a reload would throw away the page's own state), so every post
// carries the same page and new `data`. A post costs the window a redraw and counts against BeagleTerm's limit of 5
// posts a second, so the panel is re-sent only when what it shows changed, when the user asked for a refresh, or as a
// heartbeat: without one, a watcher killed outright (kill -9, a closed ssh) would leave a panel that looks live.

import { clock } from "./formats.ts";
import { duration } from "./time.ts";

export type LiveMode = "snapshot" | "watch" | "stopped";

/** The `live` field of the panel's data: the page draws its status line from it and its own clock. */
export interface Liveness {
  readonly mode: LiveMode;
  /** When the data shown was collected. */
  readonly checkedAt: number;
  /** When the data shown last differed from the collection before it. */
  readonly changedAt: number;
  /** watch: the page calls itself not live once its clock passes this without a new post. */
  readonly liveUntil?: number;
  readonly intervalS?: number;
  /** A collection is under way (only said when it takes long enough to notice). */
  readonly refreshing?: boolean;
  /** stopped: when the watcher stopped. */
  readonly stoppedAt?: number;
  /** watch: the data is older than it should be (a collection stuck past staleAfterMs): said, never hidden. */
  readonly stale?: boolean;
}

/** A watcher's data is stale once its last collection is this old: two intervals, and at least ten minutes, so one slow
 * collection (ai-usage's can take a minute) is not called stale. */
export function staleAfterMs(intervalS: number): number {
  return Math.max(2 * intervalS * 1000, 10 * 60_000);
}

/** "12m", "3h", "2d": how old, for a stale marker. */
export function ageText(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 90) return `${String(m)}m`;
  const h = Math.round(m / 60);
  return h < 48 ? `${String(h)}h` : `${String(Math.round(h / 24))}d`;
}

/** How often an unchanged panel is re-sent anyway, so it can tell a live watcher from a dead one. */
export function heartbeatMs(intervalS: number): number {
  return Math.max(5 * 60_000, 2 * intervalS * 1000);
}

/** The moment past which a watch panel with no new post should call itself not live. */
export function liveUntil(postedAt: number, intervalS: number): number {
  // One heartbeat, one interval for the collection it waits on, and a minute for a slow host.
  return postedAt + heartbeatMs(intervalS) + intervalS * 1000 + 60_000;
}

export interface PostDecision {
  /** The change key of the data last posted, undefined before the first post. */
  readonly postedKey: string | undefined;
  readonly postedAt: number | undefined;
  /** The change key of the data now. */
  readonly key: string;
  readonly now: number;
  readonly intervalS: number;
  /** The user asked for this refresh: answer it even when nothing changed. */
  readonly asked: boolean;
  /** The panel says "refreshing…" and must be told it is done. */
  readonly showingRefreshing: boolean;
}

export function shouldPost(d: PostDecision): boolean {
  if (d.postedKey === undefined || d.postedAt === undefined) return true;
  if (d.key !== d.postedKey || d.asked || d.showingRefreshing) return true;
  return d.now - d.postedAt >= heartbeatMs(d.intervalS);
}

/** A model's identity for "did it change": its JSON without the collection time. */
export function changeKey(model: unknown): string {
  return JSON.stringify(model, (k, v: unknown) => (k === "at" ? undefined : v));
}

export interface StatusLineInput {
  readonly name: string;
  /** The view's one-line summary, e.g. "12 running · 3 stalled". */
  readonly brief: string;
  readonly checkedAt: number | undefined;
  readonly nextAt: number | undefined;
  readonly refreshing: boolean;
  readonly note?: string;
  readonly now: number;
  readonly columns: number;
}

/** The single terminal line a watcher keeps updated in place while the panel shows the view. */
export function statusLine(s: StatusLineInput): string {
  const parts = [s.name];
  if (s.brief !== "") parts.push(s.brief);
  if (s.checkedAt !== undefined) parts.push(`updated ${clock(s.checkedAt, s.now)}`);
  if (s.refreshing) parts.push("refreshing…");
  else if (s.nextAt !== undefined) parts.push(`next in ${duration(Math.max(0, s.nextAt - s.now))}`);
  if (s.note !== undefined && s.note !== "") parts.push(s.note);
  parts.push("r refresh", "q quit");
  const line = parts.join(" · ");
  return line.length <= s.columns ? line : `${line.slice(0, Math.max(0, s.columns - 1))}…`;
}
