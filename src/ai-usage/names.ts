// The names of the accounts seen, kept on disk: the readings (samples.ts) hold ids only, and an account signed
// out of everywhere has no name to be read. Without it that account is listed by its id (away.ts), and the user's order
// (config claudeOrder) cannot place it.
//
//   ~/.local/state/fleet-views/ai-usage-names.json   (XDG_STATE_HOME respected)   { "<account id>": "<name>" }
//
// Not taken from the last view (lib/latest.ts): that is a cache every copy writes over, a copy started before an update
// included. Bounded: at most MAX_NAMES, the ones signed in now and the ones in config claudeAccounts kept first.

import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isRecord, parseJson } from "../lib/json.ts";
import { hasOwnName, isDeclared } from "./away.ts";
import type { UsageModel } from "./model.ts";
import { readRecord, samplesFile } from "./samples.ts";

export const MAX_NAMES = 100;

export function namesFile(env: NodeJS.ProcessEnv = process.env): string {
  return join(dirname(samplesFile(env)), "ai-usage-names.json");
}

function parseNames(text: string): Map<string, string> {
  const v = parseJson(text);
  return new Map(isRecord(v) ? Object.entries(v).flatMap(([id, name]) => (typeof name === "string" && name !== "" ? [[id, name] as const] : [])) : []);
}

export function readNames(file: string = namesFile()): Map<string, string> {
  try {
    return parseNames(readRecord(file));
  } catch {
    return new Map();
  }
}

/** Add the names in `m` to the file and return all of them. Written only when something changed. Never throws: a full disk
 * only costs the record. */
export function recordNames(m: UsageModel, declared: readonly string[] = [], file: string = namesFile()): Map<string, string> {
  const named = m.accounts.filter((a) => a.away === undefined && (a.tool === "claude" ? a.label !== "" : a.tool !== "opencode" && a.label.includes("@")));
  const seen = new Map(named.map((a) => [a.id, a.label]));
  let kept: Map<string, string>;
  try {
    kept = parseNames(readRecord(file));
  } catch {
    // There, but unreadable: not written over.
    return seen;
  }
  for (const a of named) {
    const name = hasOwnName(a) ? undefined : kept.get(a.id);
    if (name !== undefined) seen.set(a.id, name);
  }
  const away = [...kept].filter(([id]) => !seen.has(id));
  const always = ([id, label]: readonly [string, string]): boolean => id.startsWith("claude:") && isDeclared({ tool: "claude", label }, declared);
  let over = away.length + seen.size - MAX_NAMES;
  const all = new Map([...away.filter((x) => over <= 0 || always(x) || over-- <= 0), ...seen]);
  if (all.size === kept.size && [...all].every(([id, name]) => kept.get(id) === name)) return all;
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${String(process.pid)}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(Object.fromEntries(all), null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, file);
  } catch {
    // Known for this run; tried again at the next collection.
  }
  return all;
}
