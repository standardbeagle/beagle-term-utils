// What the user knows about an account that no endpoint says, kept in a small local file (never in a repository: it
// names accounts). Read only; ai-usage never writes it.
//
//   $XDG_CONFIG_HOME/beagle-term-utils/account-notes.json (~/.config/... by default)
//   {
//     "holidayReset": { "alice@example.com": "unused", "bob@example.com": "used" }
//   }
//
// holidayReset: a one-time reset the provider granted per account (Anthropic's 2026 holiday reset). "unused" is an
// allowance still to be spent, so the panel says until when (HOLIDAY_RESET_ENDS); "used" is not listed.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { configFile } from "../lib/config.ts";
import { isRecord, parseJson } from "../lib/json.ts";

export interface AccountNotes {
  /** Account label → whether its one-time holiday reset is still unused. */
  readonly holidayReset: ReadonlyMap<string, "used" | "unused">;
}

/** The first moment the 2026 holiday reset can no longer be used: it ends Thu 24 Dec, 11:59 pm Pacific. */
export const HOLIDAY_RESET_ENDS = Date.parse("2026-12-25T00:00:00-08:00");
/** The deadline in words, on Anthropic's clock and in US Central. */
export const HOLIDAY_RESET_DEADLINE = "Thu 24 Dec, 11:59 pm Pacific (Fri 1:59 am Central)";

export const NO_NOTES: AccountNotes = { holidayReset: new Map() };

export function parseNotes(text: string | undefined): AccountNotes {
  const v = text === undefined ? undefined : parseJson(text);
  const h = isRecord(v) ? v["holidayReset"] : undefined;
  const holidayReset = new Map<string, "used" | "unused">();
  if (isRecord(h)) {
    for (const [label, state] of Object.entries(h)) {
      if (state === "used" || state === "unused") holidayReset.set(label, state);
    }
  }
  return { holidayReset };
}

export function notesFile(env: NodeJS.ProcessEnv = process.env): string {
  return join(dirname(configFile(env)), "account-notes.json");
}

export function readNotes(env: NodeJS.ProcessEnv = process.env): AccountNotes {
  try {
    return parseNotes(readFileSync(notesFile(env), "utf8"));
  } catch {
    return NO_NOTES;
  }
}
