// The accounts remembered from earlier views that no host is signed in to now: listed with what was last read, never
// dropped. Decided here, for every view and for `--json`: model.ts appends them, and each view says them in the words
// of words.ts (awayLine). They carry no `leftPct` or `binding`, so nothing counts an old reading as room there now.

import type { Sample } from "./burn.ts";
import type { AccountView } from "./model.ts";
import type { Tool, UsageWindow } from "./probe.ts";

/** An account no host reported this time. */
export interface Away {
  /** When its usage was last read; absent when no reading is kept. */
  readonly readAt?: number;
  /** Some host was not read, so it may still be signed in there. */
  readonly unsure?: true;
}

/** An id made from a token (probe.ts fingerprint): a new one with every sign-in. */
const HASH = /:[0-9a-f]{12}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The tool of a remembered id, when the id lasts: an account's own id, never the hash of a token, which changes with
 * every sign-in and would list one account many times. opencode's providers are keys, not accounts signed out of. */
function toolOf(id: string, name: string | undefined): Tool | undefined {
  const [tool, ...rest] = id.split(":");
  const own = rest.join(":");
  if (tool === "agy") return own.includes("@") ? tool : undefined;
  if (tool !== "claude" && tool !== "codex") return undefined;
  return (name?.includes("@") ?? false) || UUID.test(own) ? tool : undefined;
}

export function awayAccounts(
  present: readonly AccountView[], samples: readonly Sample[], names: ReadonlyMap<string, string>, now: number, unsure: boolean,
): AccountView[] {
  const latest = new Map<string, Map<string, Sample>>();
  for (const s of samples) {
    if (s.at > now) continue;
    const windows = latest.get(s.id) ?? new Map<string, Sample>();
    if (s.at >= (windows.get(s.window)?.at ?? 0)) windows.set(s.window, s);
    latest.set(s.id, windows);
  }
  const out: AccountView[] = [];
  for (const id of new Set([...names.keys(), ...latest.keys()])) {
    const name = names.get(id);
    const tool = toolOf(id, name);
    if (tool === undefined) continue;
    const label = name ?? (tool === "agy" ? id.slice(tool.length + 1) : id.slice(tool.length + 1, tool.length + 9));
    // One login can be two accounts (two workspaces): a shared name makes them one only where an id does not last.
    const sameAs = (a: AccountView): boolean => a.tool === tool && a.label === label && (HASH.test(a.id) || HASH.test(id));
    if (present.some((a) => a.id === id || sameAs(a))) continue;
    const read = [...(latest.get(id)?.values() ?? [])];
    const windows = read.map((s): UsageWindow => ({ name: s.window, usedPct: s.usedPct, ...(s.resetsAt === undefined ? {} : { resetsAt: s.resetsAt }) }));
    const away: Away = {
      // When the week, the window the views quote, was read.
      ...(read.length === 0 ? {} : { readAt: read.find((s) => s.window === "week")?.at ?? Math.max(...read.map((s) => s.at)) }),
      ...(unsure ? { unsure: true as const } : {}),
    };
    const twin = out.findIndex(sameAs);
    if (twin >= 0 && (out[twin]?.away?.readAt ?? 0) >= (away.readAt ?? 0)) continue;
    if (twin >= 0) out.splice(twin, 1);
    out.push({ id, tool, label, where: "", hosts: [], windows, away });
  }
  return out.sort((a, b) => a.label.localeCompare(b.label));
}
