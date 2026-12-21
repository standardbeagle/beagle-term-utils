// Every AI account the fleet is signed in to, once each, with how much of each usage window is left.

import { type Burn, burnOf, type Sample } from "./burn.ts";
import type { Account, ProbeResult, Tool, UsageWindow } from "./probe.ts";

export interface HostProbe {
  /** The machines.txt label, or this host's name when it has no row. */
  readonly host: string;
  readonly result?: ProbeResult;
  readonly error?: string;
}

export interface AccountView extends Account {
  /** Where this account is signed in: "runner1", "runner1 win", "runner3 cliproxy". */
  readonly hosts: readonly string[];
  /** The tightest window's percent left (0..100), when any window has a percentage. */
  readonly leftPct?: number;
  /** That window. */
  readonly binding?: UsageWindow;
  /** How fast that window is being used, from the readings over time (burn.ts); absent with too few readings. */
  readonly burn?: Burn;
}

export interface UsageModel {
  readonly at: number;
  readonly accounts: readonly AccountView[];
  readonly hostErrors: readonly { readonly host: string; readonly error: string }[];
  readonly hostsProbed: number;
  /** Every host read, with why not where it was not. */
  readonly hosts: readonly { readonly host: string; readonly error?: string }[];
  /** The host this view runs on, as its row is named in `hosts`: its own sign-ins are the ones its terminals use. */
  readonly here?: string;
}

export const TOOL_ORDER: readonly Tool[] = ["claude", "codex", "agy", "opencode"];

export const TOOL_NAME: Readonly<Record<Tool, string>> = {
  claude: "Claude",
  codex: "Codex · ChatGPT",
  agy: "agy · Antigravity",
  opencode: "opencode providers",
};

export function leftOf(w: UsageWindow): number | undefined {
  return w.usedPct === undefined ? undefined : Math.max(0, Math.min(100, 100 - w.usedPct));
}

/** The window that runs out first: least left, then soonest reset; a scoped window only when it is all there is. */
export function bindingWindow(windows: readonly UsageWindow[]): UsageWindow | undefined {
  // A scoped limit (one model's share) runs out without stopping the account; it binds only when nothing else is read.
  const whole = windows.filter((w) => w.scope === undefined && leftOf(w) !== undefined);
  let best: UsageWindow | undefined;
  for (const w of whole.length > 0 ? whole : windows) {
    const left = leftOf(w);
    if (left === undefined) continue;
    const bestLeft = best === undefined ? undefined : leftOf(best);
    if (best === undefined || bestLeft === undefined || left < bestLeft
      || (left === bestLeft && (w.resetsAt ?? Infinity) < (best.resetsAt ?? Infinity))) {
      best = w;
    }
  }
  return best;
}

function quality(a: Account): number {
  return (a.error === undefined ? 1000 : 0) + a.windows.length * 10 + (a.label.includes("@") ? 1 : 0);
}

function placeOf(host: string, where: string): string {
  return where === "wsl" ? host : `${host} ${where}`;
}

/** One row per account id. The best read of it wins (no error, most windows), but a readable name from any host is
 * kept: opencode's ChatGPT sign-in has no email, CLIProxyAPI's copy of the same account does. */
export function mergeAccounts(probes: readonly HostProbe[]): AccountView[] {
  const byId = new Map<string, { best: Account; label: string; hosts: Set<string> }>();
  for (const p of probes) {
    for (const a of p.result?.accounts ?? []) {
      const seen = byId.get(a.id);
      const place = placeOf(p.host, a.where);
      if (seen === undefined) {
        byId.set(a.id, { best: a, label: a.label, hosts: new Set([place]) });
        continue;
      }
      seen.hosts.add(place);
      if (quality(a) > quality(seen.best)) seen.best = a;
      if (!seen.label.includes("@") && a.label.includes("@")) seen.label = a.label;
    }
  }
  const out: AccountView[] = [];
  for (const { best, label, hosts } of byId.values()) {
    const binding = bindingWindow(best.windows);
    const leftPct = binding === undefined ? undefined : leftOf(binding);
    out.push({
      ...best,
      label,
      hosts: [...hosts].sort(),
      ...(binding === undefined ? {} : { binding }),
      ...(leftPct === undefined ? {} : { leftPct }),
    });
  }
  return out.sort((a, b) =>
    TOOL_ORDER.indexOf(a.tool) - TOOL_ORDER.indexOf(b.tool)
    || (a.error === undefined ? 0 : 1) - (b.error === undefined ? 0 : 1)
    || (b.leftPct ?? -1) - (a.leftPct ?? -1)
    || a.label.localeCompare(b.label));
}

/** This host's name among the probes: the machines.txt row that reached this same machine, else the local probe's. */
export function hereHost(local: HostProbe, remote: readonly HostProbe[]): string {
  const localId = local.result?.machineId;
  return (localId === undefined ? undefined : remote.find((r) => r.result?.machineId === localId)?.host) ?? local.host;
}

/** The probe run on this host stands in for its machines.txt row only when no row reached the same machine. */
export function dropDuplicateHosts(local: HostProbe, remote: readonly HostProbe[]): HostProbe[] {
  const localId = local.result?.machineId;
  const covered = localId !== undefined && remote.some((r) => r.result?.machineId === localId);
  return covered ? [...remote] : [local, ...remote];
}

export function buildModel(probes: readonly HostProbe[], at: number, here?: string): UsageModel {
  return {
    at,
    ...(here === undefined ? {} : { here }),
    accounts: mergeAccounts(probes),
    hostErrors: probes.flatMap((p) => (p.error === undefined ? [] : [{ host: p.host, error: p.error }])),
    hostsProbed: probes.length,
    hosts: probes.map((p) => (p.error === undefined ? { host: p.host } : { host: p.host, error: p.error })),
  };
}

/** A model read back from the latest-model file (lib/latest.ts), or undefined when it is not one this build wrote. The
 * check is of the shape render.ts walks; the file is this user's own cache, written by this same code. */
export function parseLatest(v: unknown): UsageModel | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const m = v as Partial<Record<keyof UsageModel, unknown>>;
  const isList = (x: unknown): boolean => Array.isArray(x);
  if (typeof m.at !== "number" || typeof m.hostsProbed !== "number" || !isList(m.accounts) || !isList(m.hostErrors) || !isList(m.hosts)) {
    return undefined;
  }
  const accountsOk = (m.accounts as unknown[]).every((a) =>
    typeof a === "object" && a !== null && typeof (a as { tool?: unknown }).tool === "string" && Array.isArray((a as { windows?: unknown }).windows)
    && Array.isArray((a as { hosts?: unknown }).hosts));
  return accountsOk ? (v as UsageModel) : undefined;
}

/** The model with each account's burn on its binding window, from the recorded readings. */
export function withBurn(m: UsageModel, samples: readonly Sample[], now: number): UsageModel {
  return {
    ...m,
    accounts: m.accounts.map((a) => {
      const { burn: _old, ...rest } = a;
      if (a.binding === undefined || a.error !== undefined) return rest;
      const window = a.binding.name;
      const burn = burnOf(samples.filter((x) => x.id === a.id && x.window === window), now);
      return burn === undefined ? rest : { ...rest, burn };
    }),
  };
}
