// Which Claude account a new agent starts on. Pure: the model in, an account and the reason for every other one out.
//
// Agents work on one account at a time: the one whose allowance is lost soonest, until it is nearly empty. They are not
// held to the pace line, since the aim is to use every account up before it refills, and the user's claudeOrder is for
// the user's own sessions. An account with a cap (config claudeCaps) is empty at its cap here. With no account left
// there is no pick, and nothing to fall back on: docs/pace.md, "Agents".
//
// An idle account's access token runs out within hours and is only refreshed by a session. While its sign-in stands, the
// last reading counts, or an unused week when it has refilled since: nobody used that sign-in meanwhile. A capped
// account is one the person uses elsewhere too, so only a reading of now will do for it.

import { NEARLY_EMPTY_LEFT } from "./forecast.ts";
import { type AccountView, capOf, type UsageModel } from "./model.ts";
import { WEEK_MS } from "./pace.ts";
import { isExpired } from "./probe.ts";
import { awayWhy, capText, shortName, usedText } from "./words.ts";

export interface AgentPick {
  readonly pick?: string;
  /** With no pick: why, account by account. */
  readonly why?: string;
}

interface Open {
  readonly id: string;
  readonly left: number;
  readonly resetsAt: number;
}

/** What an agent may still use of it, or why it cannot start there. */
function openTo(a: AccountView, now: number): Open | string {
  const week = a.windows.find((w) => w.name === "week");
  const resting = a.away?.readAt !== undefined && a.error !== undefined && isExpired(a.error);
  if ((a.error !== undefined || a.away !== undefined) && !(resting && a.capPct === undefined)) return `${awayWhy(a)}, so what is left is not known`;
  if (week?.usedPct === undefined || week.resetsAt === undefined) return "its week was not read";
  if (a.windows.some((w) => w !== week && w.scope === undefined && (w.usedPct ?? 0) >= 100 && (w.resetsAt ?? Infinity) > now)) return "a shorter limit is full now";
  const refills = Math.max(0, Math.ceil((now - week.resetsAt + 1) / WEEK_MS));
  const usedPct = refills > 0 ? 0 : week.usedPct;
  if (usedPct >= capOf(a)) return `${usedText(usedPct)}${a.capPct === undefined ? "" : `, ${capText(a.capPct)}`}`;
  return { id: a.id, left: capOf(a) - usedPct, resetsAt: week.resetsAt + refills * WEEK_MS };
}

/** `elsewhere` says why an account cannot be started where the caller is; undefined when it can. */
export function agentPick(m: UsageModel, now: number, elsewhere: (a: AccountView) => string | undefined = () => undefined): AgentPick {
  const open: Open[] = [];
  const why: string[] = [];
  for (const a of m.accounts) {
    if (a.tool !== "claude") continue;
    const o = elsewhere(a) ?? openTo(a, now);
    if (typeof o === "string") why.push(`${shortName(a.label)}: ${o}`);
    else open.push(o);
  }
  open.sort((a, b) => a.resetsAt - b.resetsAt || b.left - a.left || a.id.localeCompare(b.id));
  const best = open.find((o) => o.left > NEARLY_EMPTY_LEFT) ?? open[0];
  if (best !== undefined) return { pick: best.id };
  return { why: why.length === 0 ? "no Claude account is signed in here" : why.join("; ") };
}
