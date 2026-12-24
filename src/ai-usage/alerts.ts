// ai-usage's alerts, two kinds, one notice per account per kind:
//
//   low:<id>   an account with less than N% left in its tightest window (--alert N, default 10). Raised when it drops
//              below N, raised again when it is empty, and replaced by "down to N% used" once it is back above N. A paced
//              account (Claude, Codex) whose week reads is left to its pace alert unless it is empty: 96% used an hour
//              before its reset is on pace, not an alarm.
//   pace:<id>  a paced account (pace.ts: Claude to 5/7 of its week, Codex to all of it) projected to run dry at least an
//              hour before its deadline: raised once, hours ahead, while there is still time to move work elsewhere.
//              The episode ends when the account is back under its pace line with no early run-dry projected (replaced
//              by "back on pace"), or when it is empty (withdrawn: the low alert says so). Between the two (over the
//              line, the projection eased) the notice stands as it is, so an account near its line does not come and go.
//
// An account this refresh could not read keeps whatever it had.

import { isGone } from "./away.ts";
import type { Alert, AlertReading } from "../lib/alerts.ts";
import { dayClockZone, timesIn } from "../lib/formats.ts";
import { type AccountView, TOOL_NAME, type UsageModel } from "./model.ts";
import { accountPace, type AccountPace, EARLY_BY_MS, paceReport } from "./pace.ts";
import { hostsText } from "./render.ts";
import { emptyIn, inRough, paceFacts, rateWords, shortName, usedLine, whenLine } from "./words.ts";

export const DEFAULT_LOW_PERCENT = 10;

const KEY = "low:";
const PACE_KEY = "pace:";

function where(a: AccountView, now: number): string {
  const reset = a.binding?.resetsAt;
  return `${reset === undefined ? "" : `resets ${dayClockZone(reset, now)} (${inRough(reset, now)}) · `}on ${hostsText(a.hosts)}`;
}

/** Claude and Codex: their state is about their week, so the window needs no naming. */
function pacedTool(a: AccountView): boolean {
  return a.tool === "claude" || a.tool === "codex";
}

/** Left to the pace alert: a paced account whose week reads and is not empty. */
function pacedAndReading(a: AccountView, now: number): boolean {
  const p = accountPace(a, now);
  return p?.pace !== undefined && p.state !== "empty";
}

export function lowAlerts(m: UsageModel, now: number, percent: number): AlertReading {
  const active: Alert[] = [];
  const byKey = new Map<string, AccountView>();
  // One signed out of everywhere is gone as far as an alert goes: its alert is withdrawn. One that is there but could
  // not be read keeps its alert (unsure).
  for (const a of m.accounts.filter((x) => !isGone(x))) {
    byKey.set(`${KEY}${a.id}`, a);
    if (a.error !== undefined || a.leftPct === undefined || a.leftPct >= percent || pacedAndReading(a, now)) continue;
    const empty = a.leftPct <= 0;
    const window = a.binding?.name ?? "";
    active.push({
      key: `${KEY}${a.id}`,
      sig: empty ? "empty" : "low",
      title: `${TOOL_NAME[a.tool]} ${shortName(a.label)}: ${empty ? "empty" : `${String(Math.round(100 - a.leftPct))}% used`}${window === "" || pacedTool(a) ? "" : ` (${window})`}`,
      summary: where(a, now),
      severity: empty ? "error" : "warning",
    });
  }
  const unread = new Set(m.hostErrors.map((e) => e.host));
  return {
    active,
    // Not read this time: the account errored, has no percentage, or is missing while some host was not reached.
    unsure: (key) => {
      const a = byKey.get(key);
      if (a === undefined) return unread.size > 0;
      return a.error !== undefined || a.leftPct === undefined;
    },
    followUp: (key) => {
      const a = byKey.get(key);
      if (a?.leftPct === undefined) return undefined; // gone from every host: withdraw
      return {
        key,
        sig: "reset",
        title: `${TOOL_NAME[a.tool]} ${shortName(a.label)}: down to ${String(Math.round(100 - a.leftPct))}% used`,
        summary: where(a, now),
        severity: "info",
      };
    },
  };
}

/** Over pace and projected to run dry at least EARLY_BY_MS before its deadline: the condition a pace alert stands for. */
export function runsDryEarly(p: AccountPace): boolean {
  const w = p.pace;
  const dryAt = w?.dryAt;
  return p.state === "over" && w !== undefined && dryAt !== undefined && w.drysEarly && w.deadline - dryAt >= EARLY_BY_MS;
}

/** "86% used, 44% expected by now · empty ~Mon 20:14 (in ~4h), 5d before reset Sat 11:00 · 3.3%/h · on box1, hub". */
function paceSummary(p: AccountPace, now: number): string {
  if (p.pace === undefined) return `on ${hostsText(p.hosts)}`;
  const f = paceFacts(p);
  return [usedLine(f), whenLine(f, now), rateWords(f), `on ${hostsText(p.hosts)}`, timesIn(now)].filter((x) => x !== undefined && x !== "").join(" · ");
}

export function paceAlerts(m: UsageModel, now: number): AlertReading {
  const report = paceReport(m, now);
  const away = new Set(m.accounts.filter(isGone).map((a) => a.id));
  const byKey = new Map(report.accounts.filter((p) => !away.has(p.id)).map((p) => [`${PACE_KEY}${p.id}`, p]));
  const active: Alert[] = report.accounts.filter(runsDryEarly).map((p) => ({
    key: `${PACE_KEY}${p.id}`,
    sig: "over",
    title: `${TOOL_NAME[p.tool]} ${shortName(p.label)}: ${p.use === "now" ? "" : "over pace · "}${emptyIn(paceFacts(p), now) ?? "soon empty"}`,
    summary: paceSummary(p, now),
    severity: "warning",
  }));
  const unread = new Set(m.hostErrors.map((e) => e.host));
  return {
    active,
    unsure: (key) => {
      const p = byKey.get(key);
      if (p === undefined) return unread.size > 0;
      if (p.state === "unknown") return true;
      // The hold: still over its line, or still projected early, without a full condition. Not yet back on pace.
      const w = p.pace;
      return p.state !== "empty" && w !== undefined && (w.deltaPct > 0 || w.drysEarly);
    },
    followUp: (key) => {
      const p = byKey.get(key);
      if (p === undefined || p.state === "empty") return undefined; // gone, or empty: the low alert speaks
      return { key, sig: "on-pace", title: `${TOOL_NAME[p.tool]} ${shortName(p.label)}: back on pace`, summary: paceSummary(p, now), severity: "info" };
    },
  };
}

/** Both kinds as one reading, each key answered by the kind that raised it. */
export function usageAlerts(m: UsageModel, now: number, percent: number): AlertReading {
  const low = lowAlerts(m, now, percent);
  const pace = paceAlerts(m, now);
  const of = (key: string): AlertReading => (key.startsWith(PACE_KEY) ? pace : low);
  return {
    active: [...low.active, ...pace.active],
    unsure: (key) => of(key).unsure(key),
    followUp: (key, raised) => of(key).followUp(key, raised),
  };
}
