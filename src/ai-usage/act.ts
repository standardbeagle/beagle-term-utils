// ai-usage's panel buttons:
//   recheck {host}     read one host's sign-ins again, now, without waiting for the next full round
//   switch {account}   sign the machines in to that account: `claude-switch <account>` (dev-setup's, a separate
//                      command; the panel shows the button only where it is on PATH). It is interactive (it opens each
//                      machine's sign-in page in your browser and waits for its Authorize, and asks once which browser
//                      profile an account uses), so it runs in a terminal of its own beside the panel (`tmux
//                      split-window`, which BeagleTerm answers with a tile), never behind a button's spinner. The panel
//                      passes the account as ai-usage labels it (the email); it never signs in or touches a token.

import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import { str, type JsonRecord } from "../lib/json.ts";
import { run } from "../lib/proc.ts";
import type { ActionOutcome } from "../lib/view.ts";
import { recheck } from "./collect.ts";
import type { UsageModel } from "./model.ts";

export const SWITCH_COMMAND = "claude-switch";

/** Whether `cmd` is an executable on PATH. */
export function onPath(cmd: string, path: string = process.env["PATH"] ?? ""): boolean {
  return path.split(delimiter).some((d) => {
    if (d === "") return false;
    try {
      accessSync(join(d, cmd), constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

async function switchTo(args: JsonRecord | undefined, m: UsageModel): Promise<ActionOutcome<UsageModel>> {
  const account = str(args, "account");
  if (account === undefined || !m.accounts.some((a) => a.tool === "claude" && a.label === account)) {
    return { flash: { text: "no such Claude account", tone: "warn" } };
  }
  if (process.env["TMUX"] === undefined) {
    return { flash: { text: `run ${SWITCH_COMMAND} ${account} in a terminal: it needs your Authorize in the browser`, tone: "warn" } };
  }
  const r = await run("tmux", ["split-window", SWITCH_COMMAND, account], { timeoutMs: 15_000 });
  return r.code === 0
    ? { flash: { text: `${SWITCH_COMMAND} ${account} is running in the new terminal beside this one`, tone: "ok" } }
    : { flash: { text: `could not open a terminal for ${SWITCH_COMMAND}: ${r.stderr.trim().split("\n")[0] ?? ""}`, tone: "bad" } };
}

export async function act(action: string, args: JsonRecord | undefined, m: UsageModel): Promise<ActionOutcome<UsageModel>> {
  if (action === "switch") return switchTo(args, m);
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
