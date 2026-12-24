// One command-line shape for every view:
//   <cmd>              print the view; inside BeagleTerm also show it as a panel above this terminal (a snapshot)
//   <cmd> --watch [s]  keep it up to date every s seconds; r refreshes now, q or Ctrl-C stops
//   <cmd> --json       the model as JSON, for scripts and agents; --max-age <s>: the latest one when it is that young
//   <cmd> --no-panel   text only, even inside BeagleTerm
//   <cmd> --pin        a one-line summary pinned above the terminal instead of the panel (pin.ts)
//   <cmd> --status     the same line as an item in BeagleTerm's status bar, kept up to date (status.ts); implies
//                      --watch, and the item is cleared when the watcher stops
//   <cmd> --open       the full view, opened from the status item (its click): shows the view's latest model at once
//                      (latest.ts, written by every collection), then refreshes and keeps watching until the user closes
//                      the panel. A snapshot would vanish with its process, so the click must not run one
//   <cmd> --watch --alert <n> / --no-alerts   when a watcher raises BeagleTerm notices (alerts.ts), or that it does not
//
// Watching with a panel, the panel is the view and the terminal keeps one status line, updated in place: printing the
// same report into the terminal as well only doubled it. Without a panel (--no-panel, outside BeagleTerm) the terminal
// shows the full text, redrawn on each refresh. When watching stops the panel stays, marked stopped, so it never
// looks live after its watcher has gone.

import { parseArgs } from "node:util";
import type { AlertReading } from "./alerts.ts";
import { inBeagleTerm, pinNote, postFrame, type SurfaceEvent, waitSurfaceEvents } from "./beaglectl.ts";
import type { Html } from "./html.ts";
import type { JsonRecord } from "./json.ts";
import { ageText, changeKey, type Liveness, liveUntil, shouldPost, staleAfterMs, statusLine } from "./live.ts";
import { latestFile, readLatest, writeLatest } from "./latest.ts";
import { Alerter } from "./notice.ts";
import { type Flash, pageHtml, type PanelData, panelData } from "./page.ts";
import { pinLine } from "./pin.ts";
import {
  clearStatus, NORMAL, parseStatusWidth, plainLine, richStatusAvailable, setStatus, statusAvailable, type StatusItem, type StatusRich,
  type StatusTone, toneOf, worseTone,
} from "./status.ts";
import { clock, clockZone } from "./formats.ts";
import { learnFormats } from "./viewer.ts";

export interface ViewSpec<M> {
  /** The command's name, also the surface id. */
  readonly name: string;
  readonly title: string;
  readonly defaultIntervalS: number;
  readonly usage: string;
  collect(): Promise<M>;
  text(model: M, now: number): string;
  /** The panel's contents (page.ts holds the page around them). */
  body(model: M, now: number): Html;
  /** The view's own stylesheet, after the shared one (html.ts). */
  readonly css?: string;
  /** The panel header's subtitle. */
  sub(model: M, now: number): string;
  /** The model in a few words, for the terminal's status line: "12 running · 3 stalled". */
  brief(model: M): string;
  /** The view in one line of markdown, for --pin and --status. */
  pin(model: M, now: number): string;
  /** A few lines of detail for the --status item's tooltip (default: the panel's subtitle). */
  statusDetail?(model: M, now: number): readonly string[];
  /** The --status item's text for a width (--status-width: NARROW, NORMAL, WIDE or characters), plain text. Without
   * it the item shows the pinned line. */
  statusText?(model: M, now: number, width: number): string;
  /** The --status item's rich parts (segments, a structured tooltip, short and long text), sent when BeagleTerm
   * advertises status.items.rich; the plain text, tone and tooltip stay what an older BeagleTerm shows. */
  statusRich?(model: M, now: number, width: number): StatusRich;
  /** The --status item's whole tooltip, laid out by the view (used as given; BeagleTerm adds what a click does). Without
   * it the tooltip is statusDetail's lines and the click. */
  statusTooltip?(model: M, now: number): string;
  /** A tone the --status item takes at least, besides what the alerts say. */
  statusTone?(model: M, now: number): StatusTone | undefined;
  /** The --status item's dot is statusTone's alone, not the alerts' or unreadable's: for a view whose item speaks for
   * one thing (ai-usage: the account this host uses), so the dot and the words agree. The alerts still raise notices. */
  readonly statusToneOwn?: boolean;
  /** The refresh could not read (all of) the data: the --status item is at least warn. */
  unreadable?(model: M): boolean;
  /** Watching inside BeagleTerm, what to raise as notices. `--alert <n>` sets the threshold the view reads. */
  readonly alerts?: {
    readonly defaultThreshold: number;
    read(model: M, now: number, threshold: number): AlertReading;
  };
  /** A button pressed in the panel, other than Refresh (which the loop answers). Watching only: a snapshot's page
   * has nobody listening, so it hides its buttons. */
  act?(action: string, args: JsonRecord | undefined, model: M): Promise<ActionOutcome<M>>;
  /** Keep each collection as the view's latest model (latest.ts), so --open shows it before collecting. `parse`
   * reads one back, undefined for anything this build does not recognise. Without it, --open starts empty. */
  readonly latest?: { parse(v: unknown): M | undefined };
}

export interface ActionOutcome<M> {
  /** What happened, shown at the top of the panel and in the status line. */
  readonly flash: Omit<Flash, "at">;
  /** A new model to show at once (ai-usage's re-check of one host). */
  readonly model?: M;
  /** Refresh now (fleet-queue after a cancel). */
  readonly refresh?: boolean;
}

export interface ViewArgs {
  readonly json: boolean;
  /** --json: the latest collection does when it is at most this many seconds old; always a new one when absent. */
  readonly maxAgeS: number | undefined;
  readonly panel: boolean;
  /** Pin a one-line summary instead of showing the panel. */
  readonly pin: boolean;
  /** Keep the one-line summary in BeagleTerm's status bar instead of showing the panel (implies watching). */
  readonly status: boolean;
  readonly watchS: number | undefined;
  readonly alerts: boolean;
  /** --alert's value, when given. */
  readonly alertThreshold: number | undefined;
  /** Opened from the status item: start from the latest model, watch, and stop when the panel is closed. */
  readonly open: boolean;
  /** --status-width, in characters (NARROW for the worst item only, WIDE for everything). */
  readonly statusWidth: number;
}

export function parseViewArgs(argv: readonly string[], defaultIntervalS: number): ViewArgs | Error {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      options: {
        json: { type: "boolean", default: false },
        "max-age": { type: "string" },
        "no-panel": { type: "boolean", default: false },
        pin: { type: "boolean", default: false },
        status: { type: "boolean", default: false },
        open: { type: "boolean", default: false },
        "status-width": { type: "string" },
        watch: { type: "boolean", default: false },
        alert: { type: "string" },
        "no-alerts": { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
      allowPositionals: true,
      strict: true,
    });
  } catch (e) {
    return e instanceof Error ? e : new Error(String(e));
  }
  if (parsed.values.help) return new Error("help");
  const [first, ...rest] = parsed.positionals;
  if (rest.length > 0 || (first !== undefined && !parsed.values.watch)) {
    return new Error(`unexpected argument: ${parsed.positionals.join(" ")}`);
  }
  if (parsed.values.status && parsed.values.pin) return new Error("--status and --pin show the same line; pick one");
  if (parsed.values.open && (parsed.values.status || parsed.values.pin || parsed.values.json)) {
    return new Error("--open is the full view; it does not go with --status, --pin or --json");
  }
  let maxAgeS: number | undefined;
  if (parsed.values["max-age"] !== undefined) {
    if (!parsed.values.json) return new Error("--max-age goes with --json");
    maxAgeS = Number(parsed.values["max-age"]);
    if (parsed.values["max-age"].trim() === "" || !Number.isFinite(maxAgeS) || maxAgeS < 0) {
      return new Error("--max-age takes a number of seconds");
    }
  }
  let watchS: number | undefined;
  // A status item is dropped when its process exits, so a one-shot --status would vanish at once: it watches.
  // --open too: a snapshot's panel goes when its process exits, which is how a click's view used to vanish.
  if (parsed.values.watch || parsed.values.status || parsed.values.open) {
    watchS = first === undefined ? defaultIntervalS : Number(first);
    if (!Number.isFinite(watchS) || watchS < 5) return new Error("--watch takes a number of seconds, at least 5");
  }
  let statusWidth = NORMAL;
  if (parsed.values["status-width"] !== undefined) {
    if (!parsed.values.status) return new Error("--status-width goes with --status");
    const w = parseStatusWidth(parsed.values["status-width"]);
    if (w instanceof Error) return w;
    statusWidth = w;
  }
  let alertThreshold: number | undefined;
  if (parsed.values.alert !== undefined) {
    alertThreshold = Number(parsed.values.alert);
    if (parsed.values.alert.trim() === "" || !Number.isFinite(alertThreshold) || alertThreshold < 0) {
      return new Error("--alert takes a number");
    }
  }
  return {
    json: parsed.values.json,
    maxAgeS,
    panel: !parsed.values["no-panel"],
    pin: parsed.values.pin,
    status: parsed.values.status,
    watchS,
    alerts: !parsed.values["no-alerts"],
    alertThreshold,
    open: parsed.values.open,
    statusWidth,
  };
}

type Wakeup = "timer" | "refresh" | "quit";

/** What ends a watcher's wait: its timer, or the user (a key, a signal). */
class Waker {
  private fire: ((why: Wakeup) => void) | undefined;
  private pending: Wakeup | undefined;

  wait(ms: number): Promise<Wakeup> {
    const pending = this.pending;
    this.pending = undefined;
    if (pending !== undefined) return Promise.resolve(pending);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.fire = undefined;
        resolve("timer");
      }, ms);
      this.fire = (why) => {
        clearTimeout(timer);
        this.fire = undefined;
        resolve(why);
      };
    });
  }

  wake(why: Wakeup): void {
    if (this.fire !== undefined) this.fire(why);
    else if (this.pending !== "quit") this.pending = why;
  }
}

/** After this long a collection is said to be under way ("refreshing…"); a quicker one is not worth a post. */
const SLOW_COLLECT_MS = 1500;

function optTone(tone: StatusTone | undefined): { tone?: StatusTone } {
  return tone === undefined ? {} : { tone };
}

/** The --status item for a model: the pinned line as plain text, its tone from what the view would alert on, a few
 * lines of detail as its tooltip, and a click that opens the full view. */
export function statusItem<M>(spec: ViewSpec<M>, model: M, line: string, now: number, threshold: number | undefined,
  width: number = NORMAL): StatusItem {
  const severities = spec.alerts === undefined
    ? []
    : spec.alerts.read(model, now, threshold ?? spec.alerts.defaultThreshold).active.map((a) => a.severity);
  const detail = spec.statusDetail?.(model, now) ?? [spec.sub(model, now)];
  return {
    text: plainLine(line),
    title: spec.statusTooltip?.(model, now)
      ?? [...detail.map(plainLine), `click: open ${spec.name}`].filter((x) => x !== "").join("\n"),
    ...optTone(spec.statusToneOwn === true
      ? spec.statusTone?.(model, now)
      : worseTone(toneOf(severities, spec.unreadable?.(model) ?? false), spec.statusTone?.(model, now))),
    click: `${spec.name} --open`,
    ...(spec.statusRich === undefined ? {} : { rich: spec.statusRich(model, now, width) }),
  };
}

/** An item whose data is older than it should be says so first, in words and a warn dot at least: a number that is
 * hours old must not pass for a live one. Its rich parts are dropped, so every BeagleTerm shows the marker. */
export function staleItem(item: StatusItem, checkedAt: number, now: number): StatusItem {
  const age = ageText(now - checkedAt);
  return {
    text: `⌛ ${age} old · ${item.text}`,
    title: `Not refreshed for ${age}: the numbers below are that old (the refresh is stuck or failing).\n${item.title ?? ""}`,
    tone: item.tone === "bad" ? "bad" : "warn",
    ...(item.click === undefined ? {} : { click: item.click }),
  };
}

/** What --status turns into here: the status bar, or (with no `beaglectl status set`) the pinned line, or (outside
 * BeagleTerm) plain watching. Says so once when it falls back. */
async function resolveStatus(args: ViewArgs, name: string): Promise<ViewArgs> {
  if (!args.status) return args;
  if (!inBeagleTerm()) {
    process.stderr.write(`${name}: --status needs a BeagleTerm terminal; watching in this terminal instead\n`);
    return { ...args, status: false };
  }
  if (await statusAvailable()) return args;
  process.stderr.write(
    `${name}: this beaglectl has no \`status set\` (BeagleTerm is older than the status bar); pinning the line above this terminal instead, as --pin does\n`,
  );
  return { ...args, status: false, pin: true };
}

export async function runView<M>(spec: ViewSpec<M>, argv: readonly string[]): Promise<number> {
  const parsed = parseViewArgs(argv, spec.defaultIntervalS);
  if (parsed instanceof Error) {
    const help = parsed.message === "help";
    (help ? process.stdout : process.stderr).write(`${help ? "" : `${spec.name}: ${parsed.message}\n\n`}${spec.usage}\n`);
    return help ? 0 : 2;
  }
  const file = latestFile(spec.name);
  const collect = async (): Promise<M> => {
    const model = await spec.collect();
    if (spec.latest !== undefined) writeLatest(file, model, Date.now());
    return model;
  };
  if (parsed.json) {
    const last = parsed.maxAgeS === undefined || spec.latest === undefined ? undefined : readLatest(file, (v) => spec.latest?.parse(v));
    const recent = last !== undefined && Date.now() - last.at <= (parsed.maxAgeS ?? 0) * 1000 ? last.model : undefined;
    process.stdout.write(`${JSON.stringify(recent ?? await collect(), null, 2)}\n`);
    return 0;
  }
  const args = await resolveStatus(parsed, spec.name);
  // Asked once: whether the window renders rich items. A plain item is what it shows otherwise.
  const rich = args.status && spec.statusRich !== undefined && await richStatusAvailable();
  const panel = (args.panel || args.status) && inBeagleTerm();
  const page = pageHtml(spec.title, spec.css);
  // --pin and --status show the same data as one line: the post carries it (PanelData.pin) and this sends only that.
  const post = async (data: PanelData, title: string, model: M | undefined): Promise<string | undefined> => {
    if (args.status) {
      if (model === undefined) return undefined;
      const now = Date.now();
      const text = spec.statusText === undefined ? data.pin ?? "" : spec.statusText(model, now, args.statusWidth);
      // A view with its own tooltip says when it read there, and the bar's 260 px are the account's, not a clock's.
      const live = data.live;
      const fresh = spec.statusTooltip !== undefined && live.mode === "watch" ? `${live.refreshing === true ? "↻ " : ""}${text}` : pinLine(text, live, now);
      const item = live.stale === true
        ? staleItem(statusItem(spec, model, text, now, args.alertThreshold, args.statusWidth), live.checkedAt, now)
        : statusItem(spec, model, fresh, now, args.alertThreshold, args.statusWidth);
      const err = await setStatus(spec.name, item, live.stale === true ? false : rich);
      return err === undefined ? undefined : `the status item could not be set: ${err}`;
    }
    if (args.pin) {
      const err = await pinNote(spec.name, title, pinLine(data.pin ?? "", data.live, Date.now()));
      return err === undefined ? undefined : `the summary could not be pinned: ${err}`;
    }
    const err = await postFrame(spec.name, title, page, data);
    return err === undefined ? undefined : `the panel could not be shown: ${err}`;
  };

  if (args.watchS === undefined) {
    const [model] = await Promise.all([collect(), learnFormats()]);
    const now = Date.now();
    process.stdout.write(`${spec.text(model, now)}\n`);
    if (panel) {
      const live: Liveness = { mode: "snapshot", checkedAt: now, changedAt: now };
      const err = await post(panelData(spec.sub(model, now), spec.body(model, now), live, undefined, spec.pin(model, now)), spec.title, model);
      if (err !== undefined) process.stderr.write(`${spec.name}: ${err}\n`);
    }
    return 0;
  }
  // An opened view is a look, not a second watcher: the --status watcher already raises the notices, and two would
  // raise each one twice.
  const alerting = spec.alerts !== undefined && args.alerts && !args.open && inBeagleTerm()
    ? { alerter: new Alerter(spec.name), threshold: args.alertThreshold ?? spec.alerts.defaultThreshold }
    : undefined;
  const stop = args.status ? () => clearStatus(spec.name) : undefined;
  const seed = args.open && spec.latest !== undefined ? readLatest(file, (v) => spec.latest?.parse(v)) : undefined;
  return watch({ ...spec, collect }, args.watchS, panel, post, alerting, stop, { seed, quitOnClose: args.open });
}

async function watch<M>(
  spec: ViewSpec<M>,
  intervalS: number,
  panel: boolean,
  post: (data: PanelData, title: string, model: M | undefined) => Promise<string | undefined>,
  alerting: { readonly alerter: Alerter; readonly threshold: number } | undefined,
  /** Instead of marking the last post stopped, take it down (--status: an item says nothing about being stopped). */
  stop: (() => Promise<void>) | undefined,
  /** --open: the model to show before the first collection, and closing the panel ends the watcher. */
  opened: { readonly seed: { readonly model: M; readonly at: number } | undefined; readonly quitOnClose: boolean },
): Promise<number> {
  const out = process.stdout;
  const tty = out.isTTY;
  const waker = new Waker();
  const s = {
    model: undefined as M | undefined,
    checkedAt: undefined as number | undefined,
    changedAt: 0,
    key: undefined as string | undefined,
    postedKey: undefined as string | undefined,
    postedAt: undefined as number | undefined,
    shown: undefined as PanelData | undefined,
    nextAt: undefined as number | undefined,
    refreshing: false,
    note: "",
    alertNote: "",
    stopped: false,
    /** The user closed the panel: it is not posted again until they press p. */
    panelOn: panel,
    flash: undefined as Flash | undefined,
  };

  const drawLine = (): void => {
    if (!panel || s.stopped) return;
    const line = statusLine({
      name: spec.name,
      brief: s.model === undefined ? "" : spec.brief(s.model),
      checkedAt: s.checkedAt,
      nextAt: s.nextAt,
      refreshing: s.refreshing,
      note: [
        s.flash !== undefined && Date.now() - s.flash.at < 60_000 ? s.flash.text : "", s.note, s.alertNote,
      ].filter((x) => x !== "").join(" · "),
      now: Date.now(),
      columns: (out.columns > 0 ? out.columns : 120) - 1,
    });
    out.write(tty ? `\r\x1b[2K${line}` : `${line}\n`);
  };
  const ticker = panel && tty ? setInterval(drawLine, 1000) : undefined;
  // A collection stuck past staleAfterMs: what is shown is re-sent marked stale (once per stuck collection), so a status
  // item or a panel never shows hours-old numbers as live. The next collection clears it.
  let staleSent = false;
  const staleCheck = setInterval(() => {
    const now = Date.now();
    if (staleSent || s.shown === undefined || s.checkedAt === undefined || now - s.checkedAt < staleAfterMs(intervalS)) return;
    staleSent = true;
    void send({ ...s.shown, live: { ...s.shown.live, stale: true } });
  }, 30_000);
  staleCheck.unref();

  // Posts go out one at a time, in order: a "refreshing…" still on its way must not land after "stopped".
  let posting = Promise.resolve();
  const send = (data: PanelData, title: string = spec.title): Promise<void> => {
    const model = s.model;
    posting = posting.then(async () => {
      const err = await post(data, title, model);
      s.note = err ?? "";
      if (err !== undefined && !(panel && tty)) process.stderr.write(`${spec.name}: ${err}\n`);
    });
    return posting;
  };

  const watchLive = (now: number): Liveness => ({
    mode: "watch", checkedAt: s.checkedAt ?? now, changedAt: s.changedAt, intervalS, liveUntil: liveUntil(now, intervalS),
  });
  /** Show the current model now. */
  const show = async (now: number): Promise<void> => {
    if (s.model === undefined || !s.panelOn) return;
    s.shown = panelData(spec.sub(s.model, now), spec.body(s.model, now), watchLive(now), s.flash, spec.pin(s.model, now));
    await send(s.shown);
    s.postedKey = s.key;
    s.postedAt = now;
  };

  // A quit ends the watcher at once, even in the middle of a collection (ai-usage's can take a minute).
  let quit = false;
  let quitNow = (): void => undefined;
  const quitRequested = new Promise<void>((resolve) => {
    quitNow = resolve;
  });
  const requestQuit = (): void => {
    quit = true;
    quitNow();
    waker.wake("quit");
  };

  // Keys: r refreshes now, q (or Ctrl-C, which raw mode delivers as a byte) stops.
  const stdin = process.stdin;
  const keys = stdin.isTTY;
  if (keys) {
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("data", (b: Buffer) => {
      for (const ch of b.toString("utf8")) {
        if (ch === "q" || ch === "Q" || ch === "\x03" || ch === "\x04") requestQuit();
        else if (ch === "r" || ch === "R") waker.wake("refresh");
        else if ((ch === "p" || ch === "P") && panel && !s.panelOn) {
          s.panelOn = true;
          s.note = "";
          waker.wake("refresh");
        }
      }
    });
  }
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, requestQuit);

  // --open: the latest model the view has, shown at once and marked as refreshing; the first collection replaces it.
  let seededRefreshing = false;
  if (opened.seed !== undefined) {
    const { model, at } = opened.seed;
    Object.assign(s, { model, key: changeKey(model), checkedAt: at, changedAt: at });
    if (panel && s.panelOn) {
      const now = Date.now();
      s.shown = panelData(spec.sub(model, now), spec.body(model, now), { ...watchLive(now), refreshing: true }, undefined, spec.pin(model, now));
      seededRefreshing = true;
      // Not awaited: the collection starts now, beside the post.
      void send(s.shown);
      s.postedKey = s.key;
      s.postedAt = now;
    } else if (!panel) {
      out.write(`${spec.text(model, at)}\n`);
    }
  }

  const loop = async (): Promise<void> => {
    let asked = false;
    for (;;) {
      s.refreshing = true;
      s.nextAt = undefined;
      drawLine();
      let showingRefreshing = seededRefreshing;
      seededRefreshing = false;
      let slowPost: Promise<void> | undefined;
      // Not when the seeded post already says "refreshing".
      const slow = s.panelOn && s.shown !== undefined && !showingRefreshing
        ? setTimeout(() => {
          const shown = s.shown;
          if (shown === undefined) return;
          showingRefreshing = true;
          slowPost = send({ ...shown, live: { ...shown.live, refreshing: true } });
        }, SLOW_COLLECT_MS)
        : undefined;
      const [model, saidElsewise] = await Promise.all([spec.collect(), learnFormats()]);
      clearTimeout(slow);
      await slowPost;
      if (quit) return;
      const now = Date.now();
      const key = changeKey(model);
      if (key !== s.key) s.changedAt = now;
      Object.assign(s, { model, key, checkedAt: now, refreshing: false, nextAt: now + intervalS * 1000 });
      const wasStale = staleSent;
      staleSent = false;
      if (!panel) {
        if (tty) out.write("\x1b[H\x1b[2J");
        out.write(`${spec.text(model, now)}\n`);
      } else if (s.panelOn && shouldPost({
        postedKey: s.postedKey, postedAt: s.postedAt, key, now, intervalS, asked: asked || saidElsewise, showingRefreshing: showingRefreshing || wasStale,
      })) {
        await show(now);
      }
      if (alerting !== undefined && spec.alerts !== undefined) {
        const problem = await alerting.alerter.update(spec.alerts.read(model, now, alerting.threshold), now);
        const up = alerting.alerter.raised;
        s.alertNote = problem ?? (up === 0 ? "" : `${String(up)} alert${up === 1 ? "" : "s"} up`);
        if (problem !== undefined && !(panel && tty)) process.stderr.write(`${spec.name}: ${problem}\n`);
      }
      drawLine();
      const why = await waker.wait(intervalS * 1000);
      if (why === "quit") return;
      asked = why === "refresh";
    }
  };

  // Presses on the panel. The wait names no surface: waiting on one by id would make BeagleTerm file it as a question.
  const onEvent = async (e: SurfaceEvent): Promise<void> => {
    if (e.surfaceId !== spec.name || s.stopped) return;
    if (e.type === "dismissed") {
      // Opened from the status item, the panel is the whole point: closing it is closing the view.
      if (opened.quitOnClose) {
        Object.assign(s, { panelOn: false, shown: undefined });
        requestQuit();
        return;
      }
      Object.assign(s, { panelOn: false, shown: undefined, postedKey: undefined, note: "panel closed · p shows it again" });
      drawLine();
      return;
    }
    if (e.actionId === undefined) return;
    if (e.actionId === "refresh") {
      waker.wake("refresh");
      return;
    }
    if (spec.act === undefined || s.model === undefined) return;
    s.note = `${e.actionId}…`;
    drawLine();
    const r = await spec.act(e.actionId, e.values, s.model);
    const now = Date.now();
    s.flash = { ...r.flash, at: now };
    s.note = "";
    if (r.model !== undefined) {
      const key = changeKey(r.model);
      if (key !== s.key) s.changedAt = now;
      Object.assign(s, { model: r.model, key, checkedAt: now });
    }
    // Re-sent even when nothing else changed: it shows the outcome and re-enables the pressed button.
    await show(now);
    drawLine();
    if (r.refresh === true) waker.wake("refresh");
  };
  const listening = new AbortController();
  // A function, not the property: TypeScript would keep its narrowing across the await.
  const done = (): boolean => listening.signal.aborted;
  const listen = async (): Promise<void> => {
    while (!done()) {
      const events = await waitSurfaceEvents(600, listening.signal);
      if (done()) return;
      if (events instanceof Error) {
        await new Promise((r) => setTimeout(r, 5000));
        continue;
      }
      for (const e of events) {
        onEvent(e).catch((err: unknown) => {
          s.note = `${e.actionId ?? e.type} failed: ${err instanceof Error ? err.message : String(err)}`;
        });
      }
    }
  };
  if (panel) void listen();

  await Promise.race([loop(), quitRequested]);
  quit = true;
  listening.abort();
  s.stopped = true;
  if (ticker !== undefined) clearInterval(ticker);
  clearInterval(staleCheck);
  if (keys) {
    stdin.setRawMode(false);
    stdin.pause();
  }
  const now = Date.now();
  if (stop !== undefined) {
    await posting;
    await stop();
  } else if (s.panelOn && s.shown !== undefined) {
    const live: Liveness = { ...s.shown.live, mode: "stopped", stoppedAt: now, refreshing: false };
    await send({ ...s.shown, live }, `${spec.title} · stopped ${clockZone(now, now)}`);
  }
  if (panel) {
    const after = stop !== undefined ? " · status item cleared" : s.shown !== undefined ? " · the last view stays, marked stopped" : "";
    out.write(`${tty ? "\r\x1b[2K" : ""}${spec.name} · stopped ${clock(now, now)}${after}${s.note === "" ? "" : ` · ${s.note}`}\n`);
  }
  // A collection still in flight (an ssh probe) would keep node running until it ends.
  setTimeout(() => process.exit(0), 300).unref();
  return 0;
}

