// ai-usage's alerts, two kinds, one notice per account per kind:
//
//   low:<id>   an account with less than N% left in its tightest window (--alert N, default 10). Raised when it drops
//              below N, raised again when it runs out, and replaced by "back to N% left" once it is above N again.
//   pace:<id>  a paced account (pace.ts: Claude to 5/7 of its week, Codex to all of it) projected to run dry at least an
//              hour before its deadline: raised once, hours ahead, while there is still time to move work elsewhere.
//              The episode ends when the account is back under its pace line with no early run-dry projected (replaced
//              by "back on pace"), or when it is used up (withdrawn: the low alert says so). Between the two (over the
//              line, the projection eased) the notice stands as it is, so an account near its line does not come and go.
//
// An account this refresh could not read keeps whatever it had.

import type { Alert, AlertReading } from "../lib/alerts.ts";
import { until } from "../lib/time.ts";
import { type AccountView, TOOL_NAME, type UsageModel } from "./model.ts";
import { type AccountPace, EARLY_BY_MS, paceReport, utcClock } from "./pace.ts";
import { hostsText } from "./render.ts";

export const DEFAULT_LOW_PERCENT = 10;

const KEY = "low:";
const PACE_KEY = "pace:";

function where(a: AccountView, now: number): string {
  const reset = a.binding?.resetsAt;
  return `${reset === undefined ? "" : `resets ${until(reset, now)} · `}on ${hostsText(a.hosts)}`;
}

export function lowAlerts(m: UsageModel, now: number, percent: number): AlertReading {
  const active: Alert[] = [];
  const byKey = new Map<string, AccountView>();
  for (const a of m.accounts) {
    byKey.set(`${KEY}${a.id}`, a);
    if (a.error !== undefined || a.leftPct === undefined || a.leftPct >= percent) continue;
    const empty = a.leftPct <= 0;
    const window = a.binding?.name ?? "";
    active.push({
      key: `${KEY}${a.id}`,
      sig: empty ? "empty" : "low",
      title: `${TOOL_NAME[a.tool]} ${a.label}: ${empty ? "used up" : `${String(Math.round(a.leftPct))}% left`}${window === "" ? "" : ` (${window})`}`,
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
        title: `${TOOL_NAME[a.tool]} ${a.label}: back to ${String(Math.round(a.leftPct))}% left`,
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

function paceSummary(p: AccountPace, now: number): string {
  const w = p.pace;
  if (w === undefined) return `on ${hostsText(p.hosts)}`;
  const point = p.tool === "claude" ? `5/7 point ${utcClock(w.deadline)} · ` : "";
  return `${String(Math.round(w.usedPct))}% used, pace ${String(Math.round(w.linePct))}% · ${point}resets ${until(w.resetsAt, now)} · on ${hostsText(p.hosts)}`;
}

export function paceAlerts(m: UsageModel, now: number): AlertReading {
  const report = paceReport(m, now);
  const byKey = new Map(report.accounts.map((p) => [`${PACE_KEY}${p.id}`, p]));
  const active: Alert[] = report.accounts.filter(runsDryEarly).map((p) => ({
    key: `${PACE_KEY}${p.id}`,
    sig: "over",
    title: `${TOOL_NAME[p.tool]} ${p.label}: over pace, runs dry ~${utcClock(p.pace?.dryAt ?? now)}`,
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
      if (p === undefined || p.state === "empty") return undefined; // gone, or used up: the low alert speaks
      return { key, sig: "on-pace", title: `${TOOL_NAME[p.tool]} ${p.label}: back on pace`, summary: paceSummary(p, now), severity: "info" };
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
