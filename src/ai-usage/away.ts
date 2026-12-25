// The accounts with no live reading now, each with what was last read of it: signed in nowhere, or there but not
// readable (an expired access token, a refused or failed read). Never dropped, and never "unknown" once anything was
// read. The accounts named in config claudeAccounts are listed even when nothing was ever read of them. Decided here, for
// every view and for `--json`: model.ts applies it, and each view says them in the words of words.ts (awayLine). They
// carry no `leftPct` or `binding`, so nothing counts an old reading as room there now. The states: models/last-reading.kdl.

import type { Sample } from "./burn.ts";
import type { AccountView } from "./model.ts";
import { isEmptyAnswer, isExpired, isLimited, NOT_ASKED, type Tool, type UsageWindow } from "./probe.ts";

/** An account without a live reading: `error` and `hosts` of its view say why. */
export interface Away {
  /** When its usage was last read; absent when no reading is kept. */
  readonly readAt?: number;
  /** It is on no host that was read, and some host was not read, so it may still be signed in there. */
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

/** The names in config claudeAccounts that `label` answers to: a name, or the start of one. */
const answersTo = (label: string, declared: string): boolean => label.toLowerCase().startsWith(declared.toLowerCase());

export function isDeclared(a: { readonly tool: Tool; readonly label: string }, declared: readonly string[]): boolean {
  return a.tool === "claude" && declared.some((d) => answersTo(a.label, d));
}

/** A Claude sign-in that gave no address is called by the start of its id (probe.ts). That is no name: it never takes
 * the place of a stored one. */
export function hasOwnName(a: Pick<AccountView, "id" | "tool" | "label">): boolean {
  return a.label !== "" && !(a.tool === "claude" && a.id.startsWith(`claude:${a.label}`));
}

/** `a` by its stored name, where the read gave none. */
export function byName(a: AccountView, names: ReadonlyMap<string, string>): AccountView {
  const name = hasOwnName(a) ? undefined : names.get(a.id);
  return name === undefined ? a : { ...a, label: name };
}

/** Its sign-in works, but nothing was read of it for longer than HELD_MS: how full it is now is unknown, and sessions may
 * still be filling it. An expired access token is not this: no session is using that sign-in. */
export function isStale(a: AccountView): boolean {
  return a.away?.readAt !== undefined && a.hosts.length > 0 && a.error !== undefined && !isExpired(a.error);
}

/** Signed in on no host that was read: gone, where one that is there but could not be read is only not known now. */
export function isGone(a: AccountView): boolean {
  return a.away !== undefined && a.hosts.length === 0;
}

/** It says something about now: a percentage, or a balance. A read that failed, or answered with neither, does not. */
function isLive(a: AccountView): boolean {
  return a.error === undefined && a.windows.some((w) => w.usedPct !== undefined || w.remaining !== undefined);
}

/** `accounts` as the hosts reported them, whatever an earlier withLastRead made of them. */
export function asReported(accounts: readonly AccountView[]): AccountView[] {
  return accounts.filter((a) => !isGone(a)).map((a) => {
    if (a.held !== undefined) {
      const { held, binding: _binding, leftPct: _left, ...rest } = a;
      return { ...rest, windows: [], error: held.error };
    }
    if (a.away === undefined) return a;
    const { away: _away, ...rest } = a;
    return { ...rest, windows: [] };
  });
}

/** How old a reading may be and still stand for now when the provider only refuses to be asked again so soon. */
export const HELD_MS = 30 * 60_000;

/** `a` with its last reading, where this read was refused as too frequent (HTTP 429), answered without limits, or not made so as not to be refused (gate.ts),
 * and that reading is recent: the
 * sign-in works, so the account is read, a little late. A window that has reset since is left out; without the week's,
 * or with nothing recent, undefined. */
export function heldReading(a: AccountView, samples: readonly Sample[], now: number): AccountView | undefined {
  if (!isLimited(a.error) && !isEmptyAnswer(a.error) && a.error !== NOT_ASKED) return undefined;
  const latest = new Map<string, Sample>();
  for (const s of samples) {
    if (s.id === a.id && s.at <= now && s.at >= now - HELD_MS && s.at >= (latest.get(s.window)?.at ?? 0)) latest.set(s.window, s);
  }
  const readAt = Math.max(...[...latest.values()].map((s) => s.at));
  const read = [...latest.values()].filter((s) => s.at === readAt && (s.resetsAt === undefined || s.resetsAt > now));
  if (!read.some((s) => a.tool !== "claude" || s.window === "week")) return undefined;
  const { error = NOT_ASKED, ...rest } = a;
  return {
    ...rest,
    windows: read.map((s): UsageWindow => ({ name: s.window, usedPct: s.usedPct, ...(s.window.includes(" \u00b7 week") ? { scope: s.window.split(" ")[0]?.toLowerCase() ?? s.window } : {}), ...(s.resetsAt === undefined ? {} : { resetsAt: s.resetsAt }) })),
    held: { readAt, error },
  };
}

interface Remembered {
  readonly id: string;
  readonly tool: Tool;
  readonly label: string;
  readonly windows: readonly UsageWindow[];
  readonly readAt?: number;
}

/** One login can be two accounts (two workspaces): a shared name makes them one only where an id does not last. */
function sameAs(a: Pick<AccountView, "id" | "tool" | "label">, b: Pick<AccountView, "id" | "tool" | "label">): boolean {
  return a.id === b.id || (a.tool === b.tool && a.label === b.label && (HASH.test(a.id) || HASH.test(b.id)));
}

function remember(samples: readonly Sample[], names: ReadonlyMap<string, string>, now: number): Remembered[] {
  const latest = new Map<string, Map<string, Sample>>();
  for (const s of samples) {
    if (s.at > now) continue;
    const windows = latest.get(s.id) ?? new Map<string, Sample>();
    if (s.at >= (windows.get(s.window)?.at ?? 0)) windows.set(s.window, s);
    latest.set(s.id, windows);
  }
  return [...new Set([...names.keys(), ...latest.keys()])].flatMap((id) => {
    const name = names.get(id);
    const tool = toolOf(id, name);
    if (tool === undefined) return [];
    const read = [...(latest.get(id)?.values() ?? [])];
    return [{
      id, tool,
      label: name ?? (tool === "agy" ? id.slice(tool.length + 1) : id.slice(tool.length + 1, tool.length + 9)),
      windows: read.map((s): UsageWindow => ({ name: s.window, usedPct: s.usedPct, ...(s.resetsAt === undefined ? {} : { resetsAt: s.resetsAt }) })),
      // When the window the views quote was read: the week, else the fullest.
      ...(read.length === 0 ? {} : { readAt: read.find((s) => s.window === "week")?.at ?? read.reduce((x, y) => (y.usedPct > x.usedPct ? y : x)).at }),
    }];
  });
}

/** The accounts of a round (`asReported`) with what was last read of each that has no live reading now: one that is
 * there and could not be read, one signed in nowhere, and one of `declared` that was never seen at all. */
export function withLastRead(
  present: readonly AccountView[], samples: readonly Sample[], names: ReadonlyMap<string, string>, now: number, unsure: boolean, declared: readonly string[] = [],
): AccountView[] {
  const known = remember(samples, names, now);
  const newest = (a: Pick<AccountView, "id" | "tool" | "label">): Remembered | undefined =>
    known.filter((k) => k.readAt !== undefined && sameAs(k, a)).sort((x, y) => (y.readAt ?? 0) - (x.readAt ?? 0))[0];
  const here = present.map((a): AccountView => {
    // The same account read under another id is the one to look at; this row only says why this sign-in was not.
    if (isLive(a) || a.tool === "opencode" || present.some((b) => b !== a && isLive(b) && sameAs(a, b))) return a;
    const last = newest(a);
    if (last === undefined && !isDeclared(a, declared)) return a;
    const { binding: _binding, leftPct: _left, ...rest } = a;
    return { ...rest, windows: last?.windows ?? [], away: last?.readAt === undefined ? {} : { readAt: last.readAt } };
  });
  const gone: AccountView[] = [];
  for (const { id, tool, label, windows, readAt } of known) {
    const a: AccountView = {
      id, tool, label, where: "", hosts: [], windows,
      away: { ...(readAt === undefined ? {} : { readAt }), ...(unsure ? { unsure: true as const } : {}) },
    };
    if (present.some((b) => sameAs(a, b))) continue;
    const twin = gone.findIndex((b) => sameAs(a, b));
    if (twin >= 0 && (gone[twin]?.away?.readAt ?? 0) >= (readAt ?? 0)) continue;
    if (twin >= 0) gone.splice(twin, 1);
    gone.push(a);
  }
  for (const d of declared) {
    if ([...here, ...gone].some((a) => isDeclared(a, [d]))) continue;
    gone.push({ id: `claude:declared:${d}`, tool: "claude", label: d, where: "", hosts: [], windows: [], away: unsure ? { unsure: true } : {} });
  }
  return [...here, ...gone.sort((a, b) => a.label.localeCompare(b.label))];
}
