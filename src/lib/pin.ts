// The one-line summary a view can pin above its terminal (`--pin`) instead of showing the whole panel: BeagleTerm's
// pinned note (`beaglectl surface pin`), a markdown strip folded to one line that never scrolls away.

import type { Liveness } from "./live.ts";
import { clock } from "./formats.ts";

/** Text as markdown that shows literally: emails and task names may hold _ * [ ] and the like. */
export function mdText(s: string): string {
  return s.replace(/[\\`*_[\]<>#|~]/g, (c) => `\\${c}`);
}

/** The pinned line for a view's summary (already markdown), saying how live it is. */
export function pinLine(summary: string, live: Liveness, now: number): string {
  switch (live.mode) {
    case "stopped":
      return `■ stopped ${clock(live.stoppedAt ?? now, now)} · ${summary}`;
    case "snapshot":
      return `${summary} · snapshot ${clock(live.checkedAt, now)}`;
    case "watch":
      return `${live.refreshing === true ? "↻ " : ""}${summary} · ${clock(live.checkedAt, now)}`;
  }
}
