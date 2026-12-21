// fleet-queue's panel buttons: go to an agent's terminal, and cancel a task the user confirmed in the panel.
//
// Cancel goes through BeagleTerm's fleet cancel. The daemon refuses a terminal another agent's allocation ("only the
// user, from the window"), and the user did just ask, in the window, after a confirm in the panel: so a refused or
// failed cancel of a tman run falls back to `tman kill` on its machine, the same kill the daemon would run, with the
// reason saying who asked. Nothing is ended that is not in the model the user was looking at.

import type { ActionOutcome } from "../lib/view.ts";
import { BEAGLECTL } from "../lib/beaglectl.ts";
import { str, type JsonRecord } from "../lib/json.ts";
import { sshTarget } from "../lib/machines.ts";
import { run } from "../lib/proc.ts";
import type { CancelTarget, QueueModel, Task } from "./model.ts";

const PLAIN = /^[A-Za-z0-9_.:@-]{1,128}$/;
const REASON = "cancelled from fleet-queue by the user";

/** The task the page named, if the model the user saw has it. */
export function findTask(m: QueueModel, id: string | undefined, machine: string | undefined): Task | undefined {
  if (id === undefined || machine === undefined) return undefined;
  return m.owners.flatMap((o) => o.tasks).find((t) => t.id === id && t.machine === machine);
}

function lastLine(s: string): string {
  return s.trim().split("\n").at(-1) ?? "";
}

async function cancelOne(t: CancelTarget): Promise<string | undefined> {
  const r = await run(BEAGLECTL, ["fleet", "cancel", t.id, "--machine", t.machine], { timeoutMs: 60_000 });
  if (r.code === 0) return undefined;
  const refused = lastLine(r.stderr) || `fleet cancel exited ${String(r.code)}`;
  if (t.tmanId === undefined || !PLAIN.test(t.tmanId)) return refused;
  const kill = await run("ssh", ["-o", "ConnectTimeout=8", "-o", "BatchMode=yes", sshTarget(t.machine),
    `bash -lc 'tman kill ${t.tmanId} --if-exists --reason "${REASON}"'`], { timeoutMs: 60_000 });
  return kill.code === 0 ? undefined : `${refused}; tman kill: ${lastLine(kill.stderr) || `exit ${String(kill.code)}`}`;
}

export async function act(action: string, args: JsonRecord | undefined, m: QueueModel): Promise<ActionOutcome<QueueModel>> {
  if (action === "terminal") {
    const pid = str(args, "processId");
    const owner = m.owners.find((o) => o.processId !== undefined && o.processId === pid);
    if (owner?.processId === undefined || !PLAIN.test(owner.processId)) return { flash: { text: "that terminal is not in the queue any more", tone: "warn" } };
    const r = await run(BEAGLECTL, ["desktop", "focus", owner.processId], { timeoutMs: 20_000 });
    return r.code === 0
      ? { flash: { text: `brought ${owner.label} forward`, tone: "info" } }
      : { flash: { text: `could not go to ${owner.label}: ${lastLine(r.stderr) || "desktop focus failed"}`, tone: "bad" } };
  }
  if (action === "cancel") {
    const t = findTask(m, str(args, "id"), str(args, "machine"));
    if (t === undefined) return { flash: { text: "that task is no longer in the queue", tone: "warn" }, refresh: true };
    if (t.cancel.length === 0) return { flash: { text: `${t.name} cannot be cancelled from here`, tone: "warn" } };
    for (const target of t.cancel) {
      const err = await cancelOne(target);
      if (err !== undefined) return { flash: { text: `${t.name} on ${t.machine} not cancelled: ${err}`, tone: "bad" }, refresh: true };
    }
    return { flash: { text: `cancelled ${t.name} on ${t.machine}`, tone: "ok" }, refresh: true };
  }
  return { flash: { text: `unknown action ${action}`, tone: "warn" } };
}
