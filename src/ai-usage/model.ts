// Every AI account the fleet is signed in to, once each, with how much of each usage window is left.

import { asReported, type Away, byName, heldReading, isDeclared, withLastRead } from "./away.ts";
import { type Burn, burnOf, type Sample } from "./burn.ts";
import { BLOCKING_WINDOW, capPct, type ClaudeForecast, type Estimate, forecastClaude, type ForecastOptions, type LastRead, orderRank } from "./forecast.ts";
import { type Account, isExpired, NOT_ASKED, type ProbeResult, type Tool, type UsageWindow } from "./probe.ts";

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
  /** A Claude account's part in the forecast for all of them (forecast.ts); absent with too few readings. */
  readonly use?: AccountUse;
  /** A Claude account's place in the user's order (config claudeOrder), when it names it. */
  readonly rank?: number;
  /** A Claude account's cap (config claudeCaps): agents take it for empty at this percentage. */
  readonly capPct?: number;
  /** When each of its sign-ins ends for good, by place, where the sign-in says so. An access token ends long before that
   * and is refreshed by the next session. */
  readonly loginEnds?: Readonly<Record<string, number>>;
  /** Named in config claudeAccounts: every surface lists it, whatever became of its sign-ins. */
  readonly declared?: true;
  /** No live reading this time: `windows` hold what was last read (away.ts). */
  readonly away?: Away;
  /** The provider refused this read as too frequent, and `windows` are the last reading, recent enough to stand for now
   * (away.ts heldReading): when that was, and what the refusal said. */
  readonly held?: { readonly readAt: number; readonly error: string };
}

/** What the Claude forecast says about one account. */
export interface AccountUse {
  /** The work goes to this account now; the others wait for their turn, so nothing is projected for them. */
  readonly now: boolean;
  /** In use: all Claude work together, percent of this account an hour. */
  readonly pctPerHour?: number;
  /** In use: when it runs empty, if that is before it refills. */
  readonly emptyAt?: Estimate;
  /** In use: the account to go to after it, by id and name. */
  readonly next?: { readonly id: string; readonly label?: string; readonly lastRead?: LastRead };
  /** In use, with no account worth going to: the first that will be, and when (`at`). */
  readonly nextFrom?: { readonly id: string; readonly label?: string; readonly at: number; readonly frees?: boolean };
  /** What will be left when it refills, by the forecast for all accounts. */
  readonly unusedPct?: number;
}

export interface UsageModel {
  readonly at: number;
  readonly accounts: readonly AccountView[];
  /** What was not read, so that an account missing from `accounts` may still be signed in there: a host, or one place on
   * a host that was read ("box1 win", named as in AccountView.hosts). */
  readonly hostErrors: readonly { readonly host: string; readonly error: string }[];
  readonly hostsProbed: number;
  /** Every host read, with why not where it was not. */
  readonly hosts: readonly { readonly host: string; readonly error?: string }[];
  /** The host this view runs on, as its row is named in `hosts`: its own sign-ins are the ones its terminals use. */
  readonly here?: string;
  /** How long the Claude accounts last together (forecast.ts); absent with too few readings. */
  readonly claude?: ClaudeForecast;
}

export const TOOL_ORDER: readonly Tool[] = ["claude", "codex", "agy", "opencode"];

export const TOOL_NAME: Readonly<Record<Tool, string>> = {
  claude: "Claude",
  codex: "Codex · ChatGPT",
  agy: "agy · Antigravity",
  opencode: "opencode providers",
};

/** Percent of its week at which agents take a Claude account for empty. */
export const capOf = (a: { readonly capPct?: number }): number => a.capPct ?? 100;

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

/** A sign-in that was tried says more than one whose token had run out: its answer is the account's, not the host's. One
 * not asked for says less than one that was: the answer, not the silence, is shown. */
function quality(a: Account): number {
  const read = a.error === undefined ? 1000 : isExpired(a.error) ? 0 : a.error === NOT_ASKED ? 250 : 500;
  return read + a.windows.length * 10 + (a.label.includes("@") ? 1 : 0);
}

function placeOf(host: string, where: string): string {
  return where === "wsl" ? host : `${host} ${where}`;
}

/** One row per account id. The best read of it wins (no error, most windows), but a readable name from any host is
 * kept: opencode's ChatGPT sign-in has no email, CLIProxyAPI's copy of the same account does. */
export function mergeAccounts(probes: readonly HostProbe[]): AccountView[] {
  const byId = new Map<string, { best: Account; label: string; hosts: Set<string>; ends: Record<string, number> }>();
  for (const p of probes) {
    for (const a of p.result?.accounts ?? []) {
      const seen = byId.get(a.id);
      const place = placeOf(p.host, a.where);
      if (seen === undefined) {
        byId.set(a.id, { best: a, label: a.label, hosts: new Set([place]), ends: a.loginEndsAt === undefined ? {} : { [place]: a.loginEndsAt } });
        continue;
      }
      seen.hosts.add(place);
      if (a.loginEndsAt !== undefined) seen.ends[place] = a.loginEndsAt;
      if (quality(a) > quality(seen.best)) seen.best = a;
      if (!seen.label.includes("@") && a.label.includes("@")) seen.label = a.label;
    }
  }
  const out: AccountView[] = [];
  for (const { best: { loginEndsAt: _ends, ...best }, label, hosts, ends } of byId.values()) {
    const binding = bindingWindow(best.windows);
    const leftPct = binding === undefined ? undefined : leftOf(binding);
    out.push({
      ...best,
      label,
      hosts: [...hosts].sort(),
      ...(Object.keys(ends).length === 0 ? {} : { loginEnds: ends }),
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

/** The rows of a round, with this machine's own row given what the local probe was told. This host asks about Claude
 * first and tells every later probe not to ask again (gate.ts), its own row included, and that row then stands for the
 * machine (dropDuplicateHosts): without this the answer would be dropped. An account signed in twice here has one answer,
 * the best; an expired sign-in is none, since it says nothing about the others. */
export function withOwnAnswers(local: HostProbe, remote: readonly HostProbe[]): HostProbe[] {
  const mine = local.result;
  if (mine === undefined) return [...remote];
  const answers = new Map<string, Account>();
  for (const a of mine.accounts) {
    if (a.error !== undefined && (a.error === NOT_ASKED || isExpired(a.error))) continue;
    const seen = answers.get(a.id);
    if (seen === undefined || quality(a) > quality(seen)) answers.set(a.id, a);
  }
  const answered = (a: Account): Account => {
    const own = a.error === NOT_ASKED ? answers.get(a.id) : undefined;
    return own === undefined ? a : { ...own, where: a.where };
  };
  return remote.map((r) => (r.result?.machineId === mine.machineId ? { ...r, result: { ...r.result, accounts: r.result.accounts.map(answered) } } : r));
}

/** One entry per place of this host whose sign-ins could not all be read. */
function unreadPlaces(p: HostProbe): { host: string; error: string }[] {
  const byPlace = new Map<string, string[]>();
  for (const u of p.result?.unread ?? []) {
    const place = placeOf(p.host, u.where);
    byPlace.set(place, [...(byPlace.get(place) ?? []), `${u.path} (${u.error})`]);
  }
  return [...byPlace].map(([host, files]) => ({ host, error: `sign-ins not read: ${files.join(", ")}` }));
}

export function buildModel(probes: readonly HostProbe[], at: number, here?: string): UsageModel {
  return {
    at,
    ...(here === undefined ? {} : { here }),
    accounts: mergeAccounts(probes),
    hostErrors: probes.flatMap((p) => (p.error === undefined ? unreadPlaces(p) : [{ host: p.host, error: p.error }])),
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
  const c = m.claude;
  const claudeOk = c === undefined || (typeof c === "object" && c !== null && isList((c as { accounts?: unknown }).accounts));
  return accountsOk && claudeOk ? (v as UsageModel) : undefined;
}

function useOf(a: AccountView, f: ClaudeForecast): AccountUse | undefined {
  if (!f.accounts.some((x) => x.id === a.id)) return undefined;
  const unusedPct = f.unusedPct[a.id];
  const unused = unusedPct === undefined ? {} : { unusedPct };
  const own = f.together?.find((x) => x.id === a.id);
  if (a.id !== f.inUse) {
    if (own === undefined) return { now: false, ...unused };
    return { now: true, pctPerHour: own.pctPerHour, ...(own.emptyAt === undefined ? {} : { emptyAt: own.emptyAt }), ...unused };
  }
  const { pctPerHour, emptyAt } = own ?? { pctPerHour: f.nearPctPerHour, emptyAt: f.emptyAt };
  const next = f.accounts.find((x) => x.id === f.next);
  const from = f.accounts.find((x) => x.id === f.nextFrom?.id);
  return {
    now: true,
    pctPerHour,
    ...(emptyAt === undefined ? {} : { emptyAt }),
    ...(next === undefined ? {} : { next: { id: next.id, ...(next.label === undefined ? {} : { label: next.label }), ...(next.lastRead === undefined ? {} : { lastRead: next.lastRead }) } }),
    ...(from === undefined || f.nextFrom === undefined ? {} : { nextFrom: { id: from.id, ...(from.label === undefined ? {} : { label: from.label }), at: f.nextFrom.at, ...(f.nextFrom.frees === true ? { frees: true } : {}) } }),
    ...unused,
  };
}

/** Until when a full 5 h limit stops the account. */
function blockOf(a: AccountView): { blockedUntil?: number } {
  const w = a.windows.find((x) => x.name === BLOCKING_WINDOW);
  return w?.resetsAt === undefined || leftOf(w) !== 0 ? {} : { blockedUntil: w.resetsAt };
}

/** The model with what the recorded readings say about the time ahead: for the Claude accounts one forecast together
 * (forecast.ts), for every other account the burn on its binding window (burn.ts). */
export function withBurn(m: UsageModel, samples: readonly Sample[], now: number, opts: ForecastOptions = {}): UsageModel {
  const present = asReported(m.accounts).map((a) => byName(a, opts.known ?? new Map())).map((a) => {
    const held = heldReading(a, samples, now);
    if (held === undefined) return a;
    const binding = bindingWindow(held.windows);
    const leftPct = binding === undefined ? undefined : leftOf(binding);
    return { ...held, ...(binding === undefined ? {} : { binding }), ...(leftPct === undefined ? {} : { leftPct }) };
  });
  const declared = opts.declared ?? [];
  const all = withLastRead(present, samples, opts.known ?? new Map(), now, m.hostErrors.length > 0, declared);
  const current = present.filter((a) => a.tool === "claude").map((a) => {
    const w = a.error === undefined ? a.windows.find((x) => x.name === "week") : undefined;
    return { id: a.id, label: a.label, ...(w?.usedPct === undefined ? {} : { usedPct: w.usedPct }), ...(w?.resetsAt === undefined ? {} : { resetsAt: w.resetsAt }), ...blockOf(a) };
  });
  const claude = current.length === 0 ? undefined : forecastClaude(samples, current, now, { ...opts, partial: m.hostErrors.length > 0 });
  const { claude: _was, ...model } = m;
  return {
    ...model,
    ...(claude === undefined ? {} : { claude }),
    accounts: all.map((a) => {
      const { burn: _burn, use: _use, rank: _rank, capPct: _cap, declared: _declared, ...read } = a;
      const rank = a.tool === "claude" ? orderRank(opts.order ?? [], a.label) : undefined;
      const cap = a.tool === "claude" ? capPct(opts.caps ?? {}, a.label) : undefined;
      const rest = { ...read, ...(rank === undefined ? {} : { rank }), ...(cap === undefined ? {} : { capPct: cap }), ...(isDeclared(a, declared) ? { declared: true as const } : {}) };
      if (a.binding === undefined || a.error !== undefined) return rest;
      const use = a.tool === "claude" && claude !== undefined ? useOf(a, claude) : undefined;
      const window = a.binding.name;
      // The week's own burn would contradict the forecast it is part of.
      const burn = use !== undefined && window === "week" ? undefined : burnOf(samples.filter((x) => x.id === a.id && x.window === window), now);
      return { ...rest, ...(burn === undefined ? {} : { burn }), ...(use === undefined ? {} : { use }) };
    }),
  };
}
