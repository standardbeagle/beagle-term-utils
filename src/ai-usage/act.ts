// ai-usage's panel button: read one host's sign-ins again, now, without waiting for the next full round.

import { str, type JsonRecord } from "../lib/json.ts";
import type { ActionOutcome } from "../lib/view.ts";
import { recheck } from "./collect.ts";
import type { UsageModel } from "./model.ts";

export async function act(action: string, args: JsonRecord | undefined, m: UsageModel): Promise<ActionOutcome<UsageModel>> {
  if (action !== "recheck") return { flash: { text: `unknown action ${action}`, tone: "warn" } };
  const host = str(args, "host");
  if (host === undefined || !m.hosts.some((h) => h.host === host)) return { flash: { text: "no such host", tone: "warn" } };
  const next = await recheck(host);
  if (next instanceof Error) return { flash: { text: `${host} not re-checked: ${next.message}`, tone: "bad" } };
  const read = next.hosts.find((h) => h.host === host);
  return read?.error === undefined
    ? { flash: { text: `re-checked ${host}`, tone: "ok" }, model: next }
    : { flash: { text: `${host}: ${read.error}`, tone: "bad" }, model: next };
}
