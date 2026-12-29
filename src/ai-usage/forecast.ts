// How long the Claude accounts last, taken together. Pure: readings (samples.ts) in, a forecast out.
//
// Claude accounts are used one at a time: one is worked hard until it is nearly empty, then the user signs in to the
// next. So one account's own readings say little about it: the one just switched to has no history, the one just left
// still shows a steep rate, and the ones waiting show none. The work, though, goes on across a switch. So:
//
//   the rate     is all Claude accounts' use added up, and applies to the account in use now, then to the ones after it.
//                For the next NEAR_MS it is the mean of the last hour's and the last six hours' rate; after that, the
//                last day's average, because a burst does not go on for days
//   in use       is the account whose week rose last, so a switch shows with the first point used on the new account
//   the order    is the user's (config claudeOrder), else the soonest refill first among those with room, which is what
//                `ai-usage pace` recommends
//   empty        is the account's cap where it has one (config claudeCaps), else 100 % used
//   the range    is the same forecast at SPREAD times the rate and at the rate over SPREAD. An estimate is said as a range
//
// The settings were chosen by replaying two days of readings (docs/pace.md, "How good the estimates are"). Not modelled,
// because two days cannot show it: the time of day, and accounts whose allowance per percent differs (all count alike).

import { MIN_SPAN_MS, type Sample } from "./burn.ts";

const H = 3_600_000;
const WEEK = 168 * H;

/** Which rule made an estimate: raise it with every change to what this file forecasts, so `ai-usage score` never mixes two. */
export const FORECAST_RULE = 3;

/** How long the recent rate is taken to go on; after it the last day's average applies. */
export const NEAR_MS = 6 * H;
const SHORT_MS = H;
const LONG_MS = 24 * H;
/** The range: this much faster and this much slower. */
export const SPREAD = 1.5;
/** How far ahead "do they run out" looks: one week, in which every account refills once. */
export const HORIZON_MS = WEEK;
/** An account whose week rose longer ago than this is not in use. */
const IN_USE_MS = 24 * H;
/** An account last read longer ago than this is no longer counted. */
const FORGET_MS = WEEK;
/** A reset that moved by more than this is a new week, even if the percentage did not drop. */
export const RESET_MOVED_MS = H;
const UNRANKED = Number.MAX_SAFE_INTEGER;
/** A week with this many points left, or fewer, is nearly empty: not worth switching to while any other account has more. */
export const NEARLY_EMPTY_LEFT = 10;
export const NEARLY_EMPTY_PCT = 100 - NEARLY_EMPTY_LEFT;

/** An estimated time and its range. */
export interface Estimate {
  readonly at: number;
  readonly from: number;
  /** Absent when at the slow end of the range it does not happen before the refill. */
  readonly to?: number;
}

/** An account counted by an earlier reading: this view has no live one. */
export interface LastRead {
  readonly at: number;
  /** Its week has reset since, so what it has used in the new one is not known; it is played as unused. */
  readonly resetSince?: true;
}

/** One Claude account's week, as the forecast counts it. */
export interface PoolAccount {
  readonly id: string;
  /** Absent for an account known only from the readings, whose name no view has seen. */
  readonly label?: string;
  readonly usedPct: number;
  /** Percent of the week at which it counts as empty: its cap (config claudeCaps), else 100. */
  readonly emptyPct: number;
  readonly resetsAt: number;
  /** It is signed in on some host now; one that is not can still be switched to. */
  readonly signedIn: boolean;
  /** Its place in the user's order; absent when the config does not name it. */
  readonly rank?: number;
  /** A shorter limit (5 h) is full: nothing can run on it until then, whatever its week has left. */
  readonly blockedUntil?: number;
  readonly lastRead?: LastRead;
}

/** One of several accounts in use at once: at its own rate, not the rate of all the work. */
export interface OwnUse {
  readonly id: string;
  readonly pctPerHour: number;
  /** When it runs empty at that rate, if that is before it refills. */
  readonly emptyAt?: Estimate;
}

export interface ClaudeForecast {
  /** Every account counted, the one in use first, then in the order they would be used. */
  readonly accounts: readonly PoolAccount[];
  /** The account in use now, of several the one that rose last; absent when none rose in the last day. */
  readonly inUse?: string;
  /** Every account in use now, when work runs on more than one at once: each with its own rate. Absent otherwise. */
  readonly together?: readonly OwnUse[];
  /** When the work moved to it from another account; absent when no other one was used before it in the readings. */
  readonly switchedAt?: number;
  /** The account to go to when that one is empty; absent when every other one is full, blocked or nearly empty. */
  readonly next?: string;
  /** With no `next`: the first other account that will be worth it, and when (its refill, or its 5 h limit freeing). */
  readonly nextFrom?: { readonly id: string; readonly at: number; readonly frees?: boolean };
  /** All accounts' use together, percent of one account an hour: over the next hours, and after them. */
  readonly nearPctPerHour: number;
  readonly laterPctPerHour: number;
  /** When the account in use runs empty, if that is before it refills. */
  readonly emptyAt?: Estimate;
  /** When all of them are empty at once, if that happens within HORIZON_MS. `to` is absent when at the slow end of the
   * range they last; `at` too when only the fast end runs out. `refillAt` ends it; `laterRefill` when others refill
   * before that. */
  readonly allOut?: { readonly from: number; readonly at?: number; readonly to?: number; readonly refillAt: number; readonly laterRefill?: true };
  /** What each account has left when it next refills, where even the fast end of the range leaves some. */
  readonly unusedPct: Readonly<Record<string, number>>;
}

interface Rise {
  readonly id: string;
  readonly from: number;
  readonly at: number;
  readonly pct: number;
}

/** The shorter limit that stops an account altogether when full. The per-model ones stop one model only. */
export const BLOCKING_WINDOW = "5h";

function isPoolSample(s: Sample): boolean {
  return s.id.startsWith("claude:") && s.window === "week";
}

/** Every rise in the readings. A drop, or a refill time that moved, starts a new week, whose use so far is a rise from
 * nothing. An account's first reading is not a rise: when it was used is unknown. */
function risesOf(byId: ReadonlyMap<string, readonly Sample[]>): Rise[] {
  const out: Rise[] = [];
  for (const [id, list] of byId) {
    let prev: Sample | undefined;
    for (const s of list) {
      if (prev !== undefined) {
        const renewed = s.usedPct < prev.usedPct - 1
          || (s.resetsAt !== undefined && prev.resetsAt !== undefined && Math.abs(s.resetsAt - prev.resetsAt) > RESET_MOVED_MS);
        const pct = renewed ? s.usedPct : s.usedPct - prev.usedPct;
        // The new week's use is no older than that week, however long ago the reading before it was.
        const began = renewed && s.resetsAt !== undefined ? s.resetsAt - WEEK : prev.at;
        if (pct > 0 && s.at > prev.at) out.push({ id, from: began > prev.at && began < s.at ? began : prev.at, at: s.at, pct });
      }
      prev = s;
    }
  }
  return out;
}

/** Percent an hour over the last `span`; a rise counts for the part of its interval inside it. */
function rateOver(rises: readonly Rise[], now: number, span: number): number {
  const start = now - span;
  let pct = 0;
  for (const r of rises) {
    const inside = Math.min(r.at, now) - Math.max(r.from, start);
    if (inside > 0) pct += r.pct * (inside / (r.at - r.from));
  }
  return pct / (span / H);
}

/** The account that rose last; of two in the same reading, the one that rose more, then the less used. */
function lastRisen(rises: readonly Rise[], now: number, used: (id: string) => number): string | undefined {
  let best: Rise | undefined;
  for (const r of rises) {
    if (now - r.at > IN_USE_MS) continue;
    if (best === undefined || r.at > best.at
      || (r.at === best.at && (r.pct > best.pct || (r.pct === best.pct && used(r.id) < used(best.id))))) best = r;
  }
  return best?.id;
}

/** The accounts in use at once with `inUse`, itself included. Work that moved leaves the old account standing from then
 * on; one that rose again after `inUse` had begun to rise is worked on beside it. */
function risingTogether(rises: readonly Rise[], inUse: string | undefined, now: number): string[] {
  const recent = rises.filter((r) => now - r.at <= NEAR_MS);
  const began = Math.min(...recent.filter((r) => r.id === inUse).map((r) => r.at));
  return [...new Set(recent.filter((r) => r.id === inUse || r.at > began).map((r) => r.id))];
}

/** An account's use at its own rate over the last hours, and when that empties it. */
function ownUse(a: PoolAccount, rises: readonly Rise[], now: number, span: number): OwnUse {
  const pctPerHour = rateOver(rises.filter((r) => r.id === a.id), now, span);
  const emptyIn = (scale: number): number | undefined => {
    const at = now + (Math.max(0, a.emptyPct - a.usedPct) / (pctPerHour * scale)) * H;
    return at < a.resetsAt ? at : undefined;
  };
  const [from, at, to] = [emptyIn(SPREAD), emptyIn(1), emptyIn(1 / SPREAD)];
  return { id: a.id, pctPerHour, ...(at === undefined ? {} : { emptyAt: { at, from: from ?? at, ...(to === undefined ? {} : { to }) } }) };
}

/** When the work last moved to `inUse` from another account, by the one that `lastRisen` names at each reading. */
function switchTime(rises: readonly Rise[], inUse: string | undefined, used: (id: string) => number): number | undefined {
  let holder: string | undefined;
  let moved: number | undefined;
  for (const at of [...new Set(rises.map((r) => r.at))].sort((a, b) => a - b)) {
    const id = lastRisen(rises.filter((r) => r.at === at), at, used);
    if (holder !== undefined && id !== holder) moved = at;
    holder = id;
  }
  return holder === inUse ? moved : undefined;
}

/** An account's place in config claudeOrder, whose entries are labels or the start of one ("alice" for
 * "alice@example.com"). */
export function orderRank(order: readonly string[], label: string | undefined): number | undefined {
  if (label === undefined) return undefined;
  const i = order.findIndex((o) => label.toLowerCase().startsWith(o.toLowerCase()));
  return i < 0 ? undefined : i;
}

/** Its cap in config claudeCaps, whose keys are labels or the start of one. */
export function capPct(caps: Readonly<Record<string, number>>, label: string | undefined): number | undefined {
  return Object.entries(caps).find(([name]) => label?.toLowerCase().startsWith(name.toLowerCase()) === true)?.[1];
}

const isNearlyEmpty = (a: Pick<PoolAccount, "usedPct" | "emptyPct">): boolean => a.emptyPct - a.usedPct <= NEARLY_EMPTY_LEFT;

/** The order accounts are used in: the user's first, then the soonest refill. */
export function byTurn(a: PoolAccount, b: PoolAccount): number {
  return (a.rank ?? UNRANKED) - (b.rank ?? UNRANKED) || a.resetsAt - b.resetsAt || a.id.localeCompare(b.id);
}

/** A time with every account empty, and the refill that ends it. */
interface Spell {
  readonly at: number;
  readonly refillAt: number;
}

interface Run {
  readonly emptyAt?: number;
  /** The account in use is left in this run; `next` is where the work goes when it runs empty, else when it is blocked, if anywhere. */
  readonly moved: boolean;
  readonly next?: string;
  readonly allEmpty: readonly Spell[];
  /** What each account had left when it refilled. */
  readonly left: ReadonlyMap<string, number>;
  /** What each has used at the end. */
  readonly used: ReadonlyMap<string, number>;
}

/** Play the time ahead (a week, or `horizon`) at `scale` times the forecast rate. */
function play(accounts: readonly PoolAccount[], inUse: string | undefined, now: number, near: number, later: number, scale: number, horizon = HORIZON_MS): Run {
  const st = accounts.map((a) => ({ ...a, used: a.usedPct }));
  const left = new Map<string, number>();
  const end = now + horizon;
  type Playing = (typeof st)[number];
  const open = (a: Playing, t: number): boolean => a.used < a.emptyPct && (a.blockedUntil ?? 0) <= t;
  const nearlyEmpty = (a: Playing): boolean => a.emptyPct - a.used <= NEARLY_EMPTY_LEFT;
  const first = st.find((a) => a.id === inUse && a.used < a.emptyPct);
  let cur = first;
  let firstDone = first === undefined;
  let emptyAt: number | undefined;
  let moved = false;
  let next: string | undefined;
  const allEmpty: Spell[] = [];
  let t = now;
  while (t < end) {
    for (const a of st) {
      if (a.resetsAt > t) continue;
      if (!left.has(a.id)) left.set(a.id, Math.max(0, a.emptyPct - a.used));
      if (a === first) firstDone = true;
      a.used = 0;
      a.resetsAt += WEEK;
    }
    if (cur === undefined || !open(cur, t)) {
      const opened = st.filter((a) => open(a, t)).sort(byTurn);
      // A nearly empty account takes the work only when nothing else can.
      cur = opened.find((a) => !nearlyEmpty(a)) ?? opened[0];
      if (first !== undefined && (!moved || emptyAt === t)) {
        moved = true;
        next = cur !== undefined && !nearlyEmpty(cur) ? cur.id : undefined;
      }
    }
    const nextReset = Math.min(...st.map((a) => a.resetsAt));
    const change = Math.min(end, nextReset, ...st.flatMap((a) => (a.blockedUntil !== undefined && a.blockedUntil > t ? [a.blockedUntil] : [])));
    if (cur === undefined) {
      // A short limit in the way is a wait, not the end of the week's allowance.
      if (allEmpty.at(-1)?.refillAt !== nextReset && st.every((a) => a.used >= a.emptyPct)) allEmpty.push({ at: t, refillAt: nextReset });
      t = change;
      continue;
    }
    const isNear = t < now + NEAR_MS;
    const rate = (isNear ? near : later) * scale;
    const stop = isNear ? Math.min(change, now + NEAR_MS) : change;
    const fullAt = rate > 0 ? t + ((cur.emptyPct - cur.used) / rate) * H : Infinity;
    if (fullAt <= stop) {
      cur.used = cur.emptyPct;
      t = fullAt;
      if (cur === first && !firstDone) {
        emptyAt = t;
        firstDone = true;
      }
    } else {
      cur.used += (rate * (stop - t)) / H;
      t = stop;
    }
  }
  return { left, moved, allEmpty, used: new Map(st.map((a) => [a.id, a.used])), ...(emptyAt === undefined ? {} : { emptyAt }), ...(next === undefined ? {} : { next }) };
}

/** What each account will have used `ms` from `now`, made at `now`: what a replay of the readings checks against. */
export function usedAhead(f: ClaudeForecast, now: number, ms: number): ReadonlyMap<string, number> {
  return play(f.accounts, f.inUse, now, f.nearPctPerHour, f.laterPctPerHour, 1, ms).used;
}

/** An account's week as a view just read it. */
export interface CurrentWeek {
  readonly id: string;
  readonly label: string;
  readonly usedPct?: number;
  readonly resetsAt?: number;
  readonly blockedUntil?: number;
}

export interface ForecastOptions {
  /** Config claudeOrder. */
  readonly order?: readonly string[];
  /** Config claudeCaps. */
  readonly caps?: Readonly<Record<string, number>>;
  /** Names of accounts that are signed in nowhere now, from earlier views. */
  readonly known?: ReadonlyMap<string, string>;
  /** Config claudeAccounts: the accounts always listed (away.ts). */
  readonly declared?: readonly string[];
  /** Some host was not read: an account missing from `current` may still be signed in there. */
  readonly partial?: boolean;
}

/** The forecast for every Claude account in the readings of the last week, with `current` (what this view just read) as
 * the last reading. Undefined while no account has a reading from the last day at least MIN_SPAN_MS after its first: nothing to go on. */
export function forecastClaude(samples: readonly Sample[], current: readonly CurrentWeek[], now: number, opts: ForecastOptions = {}): ClaudeForecast | undefined {
  const byId = new Map<string, Sample[]>();
  for (const s of samples) {
    if (!isPoolSample(s) || s.at > now) continue;
    const list = byId.get(s.id);
    if (list === undefined) byId.set(s.id, [s]);
    else list.push(s);
  }
  for (const list of byId.values()) list.sort((a, b) => a.at - b.at);
  // A reading on screen may not be in the record yet, but use it shows is use. Only a rise: an unchanged one
  // may be that host's last answer again, and another view may have recorded a later reading than this one's.
  for (const c of current) {
    const last = byId.get(c.id)?.at(-1);
    if (last === undefined || c.usedPct === undefined || c.resetsAt === undefined || last.at >= now) continue;
    const newWeek = last.resetsAt !== undefined && c.resetsAt - last.resetsAt > RESET_MOVED_MS;
    const sameWeek = last.resetsAt === undefined || Math.abs(c.resetsAt - last.resetsAt) <= RESET_MOVED_MS;
    if (newWeek || (sameWeek && c.usedPct > last.usedPct)) byId.get(c.id)?.push({ at: now, id: c.id, window: "week", usedPct: c.usedPct, resetsAt: c.resetsAt });
  }
  const oldest = Math.min(...[...byId.values()].flatMap((list) => {
    const [first, last] = [list[0], list.at(-1)];
    return first === undefined || last === undefined || last.at <= now - LONG_MS || last.at - first.at < MIN_SPAN_MS ? [] : [first.at];
  }));
  if (oldest === Infinity) return undefined;

  const signedIn = new Map(current.map((c) => [c.id, c]));
  /** The 5 h limit as last read, for an account this view could not read. */
  const fiveHours = new Map<string, Sample>();
  for (const s of samples) if (s.window === BLOCKING_WINDOW && s.at <= now && s.at >= (fiveHours.get(s.id)?.at ?? 0)) fiveHours.set(s.id, s);
  const accounts: PoolAccount[] = [];
  for (const id of new Set([...byId.keys(), ...signedIn.keys()])) {
    const c = signedIn.get(id);
    const last = byId.get(id)?.at(-1);
    let usedPct = c?.usedPct;
    let resetsAt = c?.resetsAt;
    let lastRead: LastRead | undefined;
    if (usedPct === undefined || resetsAt === undefined) {
      if (last?.resetsAt === undefined || now - last.at > FORGET_MS) continue;
      ({ usedPct, resetsAt } = { usedPct: last.usedPct, resetsAt: last.resetsAt });
      lastRead = { at: last.at, ...(last.resetsAt <= now ? { resetSince: true } : {}) };
    }
    // Not read since it refilled: nothing used in the week it is in now.
    if (resetsAt <= now) {
      usedPct = 0;
      resetsAt += Math.ceil((now - resetsAt + 1) / WEEK) * WEEK;
    }
    const label = c?.label ?? opts.known?.get(id);
    const place = orderRank(opts.order ?? [], label);
    const limit = fiveHours.get(id);
    const recorded = limit !== undefined && limit.usedPct >= 100 ? limit.resetsAt : undefined;
    const blockedUntil = c?.blockedUntil ?? (c?.usedPct === undefined ? recorded : undefined);
    accounts.push({
      id, ...(label === undefined ? {} : { label }), usedPct: Math.max(0, Math.min(100, usedPct)), emptyPct: capPct(opts.caps ?? {}, label) ?? 100, resetsAt, signedIn: c !== undefined,
      ...(place === undefined ? {} : { rank: place }),
      ...(blockedUntil === undefined || blockedUntil <= now ? {} : { blockedUntil }),
      ...(lastRead === undefined ? {} : { lastRead }),
    });
  }
  if (accounts.length === 0) return undefined;

  const rises = risesOf(byId);
  const span = now - oldest;
  const rate = (lookback: number): number => rateOver(rises, now, Math.min(lookback, span));
  const near = (rate(SHORT_MS) + rate(NEAR_MS)) / 2;
  const later = rate(LONG_MS);
  // Nobody works on an account that is signed in nowhere; with a host unread, or nothing read, that is not known.
  const canBeInUse = accounts.filter((a) => a.signedIn || opts.partial === true || current.length === 0);
  const usedBy = new Map(canBeInUse.map((a) => [a.id, a.usedPct]));
  const inUse = lastRisen(rises.filter((r) => usedBy.has(r.id)), now, (id) => usedBy.get(id) ?? 0);

  const beside = new Set(risingTogether(rises.filter((r) => usedBy.has(r.id)), inUse, now));
  const together = beside.size < 2 ? undefined
    : accounts.filter((a) => beside.has(a.id)).map((a) => ownUse(a, rises, now, Math.min(NEAR_MS, span)));

  const switchedAt = switchTime(rises, inUse, (id) => usedBy.get(id) ?? 0);

  accounts.sort((a, b) =>
    Number(b.id === inUse) - Number(a.id === inUse) || Number(a.usedPct >= a.emptyPct) - Number(b.usedPct >= b.emptyPct) || byTurn(a, b));
  const run = (scale: number): Run => play(accounts, inUse, now, near, later, scale);
  const [fast, mid, slow] = [run(SPREAD), run(1), run(1 / SPREAD)];
  const next = mid.moved ? mid.next : accounts.find((a) => a.id !== inUse && !isNearlyEmpty(a) && a.blockedUntil === undefined)?.id;
  const goodAt = (a: PoolAccount): number => (isNearlyEmpty(a) ? a.resetsAt : a.blockedUntil ?? now);
  const nextFrom = next !== undefined ? undefined
    : accounts.filter((a) => a.id !== inUse && goodAt(a) > now).map((a) => ({ id: a.id, at: goodAt(a), ...(!isNearlyEmpty(a) ? { frees: true } : {}) })).sort((a, b) => a.at - b.at)[0];
  const emptyAt = mid.emptyAt === undefined ? undefined
    : { at: mid.emptyAt, from: fast.emptyAt ?? mid.emptyAt, ...(slow.emptyAt === undefined ? {} : { to: slow.emptyAt }) };
  // The three runs are about the same time only where the same refill ends it.
  const spell = mid.allEmpty[0];
  const same = (r: Run): number | undefined => r.allEmpty.find((x) => x.refillAt === spell?.refillAt)?.at;
  const refillAt = (spell ?? fast.allEmpty[0])?.refillAt;
  const from = spell === undefined ? fast.allEmpty[0]?.at : same(fast) ?? spell.at;
  const to = same(slow);
  const allOut = from === undefined || refillAt === undefined ? undefined
    : {
      from,
      ...(spell === undefined ? {} : { at: spell.at, ...(to === undefined ? {} : { to }) }),
      refillAt,
      ...(accounts.some((a) => a.resetsAt < refillAt) ? { laterRefill: true as const } : {}),
    };
  const unusedPct: Record<string, number> = {};
  for (const a of accounts) {
    const sure = Math.round(fast.left.get(a.id) ?? 0);
    const pct = Math.round(mid.left.get(a.id) ?? 0);
    if (sure > 0 && pct > 0) unusedPct[a.id] = pct;
  }
  return {
    accounts,
    ...(inUse === undefined ? {} : { inUse }),
    ...(together === undefined ? {} : { together }),
    ...(switchedAt === undefined ? {} : { switchedAt }),
    ...(next === undefined ? {} : { next }),
    ...(nextFrom === undefined ? {} : { nextFrom }),
    nearPctPerHour: near,
    laterPctPerHour: later,
    ...(emptyAt === undefined ? {} : { emptyAt }),
    ...(allOut === undefined ? {} : { allOut }),
    unusedPct,
  };
}
