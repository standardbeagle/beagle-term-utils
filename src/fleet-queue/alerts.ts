// fleet-queue's alerts: a task stalled for N minutes (--alert N, default 10). One notice per task, withdrawn when it
// is no longer stalled.

import type { Alert, AlertReading } from "../lib/alerts.ts";
import { duration } from "../lib/time.ts";
import type { QueueModel } from "./model.ts";

export const DEFAULT_STALL_MINUTES = 10;

export function stallAlerts(m: QueueModel, now: number, minutes: number): AlertReading {
  const active: Alert[] = [];
  for (const o of m.owners) {
    for (const t of o.tasks) {
      if (t.state !== "stalled") continue;
      const since = t.stalledSince ?? t.queuedAt;
      if (since === undefined || now - since < minutes * 60_000) continue;
      const what = [o.label, o.project, t.kind, t.detail].filter((x) => x !== undefined && x !== "").join(" · ");
      active.push({
        key: `stalled:${t.id}@${t.machine}`,
        sig: "stalled",
        title: `Stalled ${duration(now - since)}: ${t.name} on ${t.machine}`,
        summary: `${what} — fleet-queue shows it; cancel it there or ask its agent`,
        severity: "warning",
      });
    }
  }
  // When fleet top failed there is no telling what still stalls: keep every raised alert as it is.
  const failed = m.error !== undefined;
  return { active, unsure: () => failed, followUp: () => undefined };
}
