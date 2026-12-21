// Alerts: a watcher raises a BeagleTerm notice (Inbox, phone, attention) when something needs the user, so nobody has
// to keep watching the panel. One notice per condition: a condition that holds on every refresh is raised once,
// raised again only when it changes (its `sig`), and cleared when it stops holding, either by withdrawing the notice
// or by replacing it with a follow-up ("team@ reset: 100% left"). The book of what is raised is kept in a file, so a
// restarted watcher does not raise everything again. Planning is pure; notice.ts posts.

export type Severity = "info" | "warning" | "error";

export interface Alert {
  /** Stable per condition: "stalled:<task id>@<machine>", "low:<account id>". */
  readonly key: string;
  /** The condition's state. The same key with another sig is a change, and is raised again. */
  readonly sig: string;
  readonly title: string;
  readonly summary: string;
  readonly severity: Severity;
}

export interface Raised {
  readonly sig: string;
  readonly title: string;
  readonly at: number;
  /** The notice standing for it, to withdraw when the condition clears. */
  readonly noticeId?: string;
}

export type AlertBook = Readonly<Record<string, Raised>>;

export type AlertOp =
  | { readonly op: "raise"; readonly alert: Alert; readonly prior?: Raised }
  | { readonly op: "clear"; readonly key: string; readonly raised: Raised; readonly followUp?: Alert };

/**
 * What to post and withdraw, given what is raised and what holds now. `followUp` says what replaces a raised alert
 * whose condition has cleared (undefined: withdraw it); `unsure` names keys this refresh could not judge, which stay
 * as they are.
 */
export function planAlerts(
  book: AlertBook,
  active: readonly Alert[],
  followUp: (key: string, raised: Raised) => Alert | undefined = () => undefined,
  unsure: (key: string) => boolean = () => false,
): AlertOp[] {
  const ops: AlertOp[] = [];
  const holding = new Set<string>();
  for (const a of active) {
    if (holding.has(a.key)) continue;
    holding.add(a.key);
    const prior = book[a.key];
    if (prior === undefined) ops.push({ op: "raise", alert: a });
    else if (prior.sig !== a.sig) ops.push({ op: "raise", alert: a, prior });
  }
  for (const [key, raised] of Object.entries(book)) {
    // Not knowing (a host not reached, fleet top failing) is not the condition clearing.
    if (holding.has(key) || unsure(key)) continue;
    const next = followUp(key, raised);
    ops.push(next === undefined ? { op: "clear", key, raised } : { op: "clear", key, raised, followUp: next });
  }
  return ops;
}

/** The book after an op went through. A failed raise is left out, so it is tried again on the next refresh. */
export function applyOp(book: AlertBook, op: AlertOp, at: number, noticeId: string | undefined, ok: boolean): AlertBook {
  if (op.op === "raise") {
    if (!ok) return book;
    const raised: Raised = { sig: op.alert.sig, title: op.alert.title, at, ...(noticeId === undefined ? {} : { noticeId }) };
    return { ...book, [op.alert.key]: raised };
  }
  const { [op.key]: _gone, ...rest } = book;
  return rest;
}

/** A notice key for a view's alert: BeagleTerm takes up to 128 characters. */
export function noticeKey(view: string, key: string): string {
  return `${view}.${key}`.replace(/[^A-Za-z0-9_.:@-]/g, "_").slice(0, 128);
}

/** An AlertBook read back from its file, or an empty one. */
export function parseBook(v: unknown): AlertBook {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return {};
  const out: Record<string, Raised> = {};
  for (const [k, r] of Object.entries(v)) {
    if (typeof r !== "object" || r === null) continue;
    const { sig, title, at, noticeId } = r as Record<string, unknown>;
    if (typeof sig !== "string" || typeof title !== "string" || typeof at !== "number") continue;
    out[k] = { sig, title, at, ...(typeof noticeId === "string" ? { noticeId } : {}) };
  }
  return out;
}

/** What a view says about alerts from one refresh. */
export interface AlertReading {
  readonly active: readonly Alert[];
  /** Keys this refresh could not judge: kept as raised, never cleared on missing data. */
  readonly unsure: (key: string) => boolean;
  /** What replaces a raised alert that cleared; undefined withdraws it. */
  readonly followUp: (key: string, raised: Raised) => Alert | undefined;
}
