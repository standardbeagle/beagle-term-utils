// Site settings: what differs between one person's machines and another's. Nothing site-specific is in the code.
//
//   $BEAGLE_TERM_UTILS_CONFIG, else $XDG_CONFIG_HOME/beagle-term-utils/config.json (~/.config/... by default)
//   {
//     "machines": "~/fleet/machines.txt"     the machines list (lib/machines.ts); default: machines.txt beside this file
//     "partTime": ["box4"]                      hosts that sleep by design part of the time: not answering is "asleep",
//                                          never an error
//     "claudeOrder": ["bob", "alice"]           the order the Claude accounts are used in, by name or the start of one;
//                                          without it, or for an account not named, the soonest refill goes first
//     "claudeAccounts": ["alice@", "bob@"]      the Claude accounts always listed, by name or the start of one, whether
//                                          or not any host is signed in to them or can read them now
//     "claudeCaps": {"bob@": 85}                how much of an account's week agents may use, by name or the start of one:
//                                          for them it is empty there; your own sessions are not capped
//   }
//
// A missing file is no settings, never an error: every view works on this host alone.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { isRecord, parseJson, str } from "./json.ts";

export interface Config {
  /** The machines list's path, absolute. */
  readonly machines: string;
  /** Hosts that are off by design part of the time (a build distro that runs only in one mode). */
  readonly partTime: readonly string[];
  /** The order the user works through the Claude accounts: names, or the start of one. Empty: the soonest refill first. */
  readonly claudeOrder: readonly string[];
  /** The Claude accounts every view lists whatever became of their sign-ins: names, or the start of one. */
  readonly claudeAccounts: readonly string[];
  /** Percent of its week agents may use of a Claude account, by its name or the start of one. */
  readonly claudeCaps: Readonly<Record<string, number>>;
}

export function configFile(env: NodeJS.ProcessEnv = process.env): string {
  const given = env["BEAGLE_TERM_UTILS_CONFIG"] ?? "";
  if (given !== "") return expandHome(given);
  const base = env["XDG_CONFIG_HOME"] ?? "";
  return join(base === "" ? join(homedir(), ".config") : base, "beagle-term-utils", "config.json");
}

/** `~` or `~/x` as a path under the home directory; a relative path is taken from `from`. */
export function expandHome(p: string, from?: string): string {
  const home = p === "~" ? homedir() : p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
  return isAbsolute(home) || from === undefined ? home : resolve(from, home);
}

/** The settings, from `text` (the file's contents, or undefined when there is no file). */
export function parseConfig(text: string | undefined, file: string): Config {
  const v = text === undefined ? undefined : parseJson(text);
  const machines = isRecord(v) ? str(v, "machines") : undefined;
  const dir = dirname(file);
  const names = (key: string): string[] =>
    isRecord(v) && Array.isArray(v[key]) ? v[key].filter((x): x is string => typeof x === "string" && x !== "") : [];
  const caps = isRecord(v) && isRecord(v["claudeCaps"]) ? v["claudeCaps"] : {};
  const claudeCaps = Object.fromEntries(Object.entries(caps).filter((e): e is [string, number] => e[0] !== "" && typeof e[1] === "number" && e[1] > 0 && e[1] <= 100));
  return { machines: machines === undefined || machines === "" ? join(dir, "machines.txt") : expandHome(machines, dir), partTime: names("partTime"), claudeOrder: names("claudeOrder"), claudeAccounts: names("claudeAccounts"), claudeCaps };
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const file = configFile(env);
  let text: string | undefined;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    text = undefined;
  }
  return parseConfig(text, file);
}
