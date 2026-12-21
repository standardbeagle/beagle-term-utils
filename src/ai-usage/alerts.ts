// ai-usage's alerts: an account with less than N% left in its tightest window (--alert N, default 10), and then its
// reset. One notice per account: raised when it drops below N, raised again when it runs out, and replaced by "reset"
// once it is back above N. An account this refresh could not read keeps whatever it had.

import type { Alert, AlertReading } from "../lib/alerts.ts";
import { until } from "../lib/time.ts";
import { type AccountView, TOOL_NAME, type UsageModel } from "./model.ts";
import { hostsText } from "./render.ts";

export const DEFAULT_LOW_PERCENT = 10;

const KEY = "low:";

function where(a: AccountView, now: number): string {
  const reset = a.binding?.resetsAt;
  return `${reset === undefined ? "" : `resets ${until(reset, now)} · `}on ${hostsText(a.hosts)}`;
}

export function usageAlerts(m: UsageModel, now: number, percent: number): AlertReading {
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
