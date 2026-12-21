import { beaglectlJson } from "../lib/beaglectl.ts";
import { runView } from "../lib/view.ts";
import { act } from "./act.ts";
import { DEFAULT_STALL_MINUTES, stallAlerts } from "./alerts.ts";
import { writeCache } from "./cache.ts";
import { activityIndex, buildModel, type QueueModel } from "./model.ts";
import { brief, headline, pinSummary, renderBody, renderText, statusDetail } from "./render.ts";

const USAGE = `fleet-queue — the fleet's work by agent and task: what runs, what waits and where, how long

  fleet-queue                print it; inside BeagleTerm also show it as a panel above this terminal
  fleet-queue --watch [s]    keep it up to date (default every 15 s; r refreshes now, q or Ctrl-C stops)
  fleet-queue --json         the model as JSON
  fleet-queue --no-panel     text only
  fleet-queue --pin          one line pinned above this terminal instead of the panel:
                             "fleet 3 running · 2 waiting · 1 stalled · stalled: lint-t1 on box2 · 11:20"
  fleet-queue --status       the same line in BeagleTerm's status bar, kept up to date (watches; [--watch s] sets
                             how often), coloured by the stall alert, cleared when it stops; clicking it runs
                             fleet-queue. Falls back to --pin where beaglectl has no \`status set\`
  fleet-queue --prompt [dir] the queue of the project dir (default: here) is in, for a shell prompt: "q:2▶ 1⏳",
                             nothing when it has none. Reads ~/.cache/fleet-views/queue.json, never the network;
                             shell/fleet-queue-prompt.{bash,ps1} put it in the prompt

Watching in BeagleTerm, a task stalled for 10 minutes raises a notice (Inbox, phone), once, withdrawn when it
moves again: --alert <minutes> changes the 10, --no-alerts turns them off.

beaglectl fleet top is the same allocations by machine and queue.`;

/** Collect the queue; every good collection also refreshes the prompt's cache. `activity` names the agents' terminals
 * (the cache does not need it). */
async function collect(activity = true): Promise<QueueModel> {
  const [top, act] = await Promise.all([
    beaglectlJson(["fleet", "top"]),
    activity ? beaglectlJson(["activity", "list"], 20_000) : Promise.resolve(undefined),
  ]);
  const at = Date.now();
  const model = top instanceof Error
    ? { ...buildModel(undefined, new Map(), at), error: top.message }
    : buildModel(top, activityIndex(act instanceof Error ? undefined : act), at);
  writeCache(model);
  return model;
}

export async function main(argv: readonly string[]): Promise<number> {
  // What a prompt starts in the background (prompt.ts): refresh the cache, print nothing.
  if (argv[0] === "--refresh-cache") {
    const timer = setTimeout(() => process.exit(1), 45_000);
    timer.unref();
    await collect(false);
    return 0;
  }
  return runView(
    {
      name: "fleet-queue",
      title: "Fleet queue",
      defaultIntervalS: 15,
      usage: USAGE,
      collect: () => collect(),
      text: renderText,
      body: renderBody,
      sub: headline,
      brief,
      pin: pinSummary,
      statusDetail,
      unreadable: (m) => m.error !== undefined,
      act,
      alerts: { defaultThreshold: DEFAULT_STALL_MINUTES, read: stallAlerts },
    },
    argv,
  );
}
