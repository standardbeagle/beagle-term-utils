// Posting a view's alerts as BeagleTerm notices, and the file that remembers which are up (alerts.ts plans).
//
// Notices are filed under this host (--scope host), not a project: the fleet is not any one project's. A notice is
// withdrawn by its id, which the book keeps: withdrawing a host notice by its key finds nothing.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type AlertBook, type AlertOp, type AlertReading, applyOp, noticeKey, parseBook, planAlerts } from "./alerts.ts";
import { BEAGLECTL } from "./beaglectl.ts";
import { isRecord, parseJson, rec, str } from "./json.ts";
import { run } from "./proc.ts";

/** At most this many conditions are remembered; past it the oldest are forgotten (and may be raised again). */
const MAX_BOOK = 200;

function bookFile(view: string): string {
  const dir = join(process.env["XDG_STATE_HOME"] ?? join(homedir(), ".local", "state"), "fleet-views");
  // Per terminal: a notice can be withdrawn or replaced only by the terminal that posted it.
  const terminal = (process.env["BEAGLE_PROCESS_ID"] ?? "none").replace(/[^A-Za-z0-9-]/g, "");
  return join(dir, `alerts-${view}-${terminal}.json`);
}

function readBook(file: string): AlertBook {
  try {
    return parseBook(parseJson(readFileSync(file, "utf8")));
  } catch {
    return {};
  }
}

function writeBook(file: string, book: AlertBook): string | undefined {
  const entries = Object.entries(book).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_BOOK);
  try {
    mkdirSync(join(file, ".."), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(Object.fromEntries(entries))}\n`);
    renameSync(tmp, file);
    return undefined;
  } catch (e) {
    return `alerts not remembered: ${e instanceof Error ? e.message : String(e)}`;
  }
}

export class Alerter {
  private readonly view: string;
  private readonly file: string;
  private book: AlertBook;

  constructor(view: string) {
    this.view = view;
    this.file = bookFile(view);
    this.book = readBook(this.file);
  }

  /** How many alerts are up. */
  get raised(): number {
    return Object.keys(this.book).length;
  }

  /** Raise and clear what this refresh says. Returns a problem worth showing, if any. */
  async update(reading: AlertReading, now: number): Promise<string | undefined> {
    const ops = planAlerts(this.book, reading.active, reading.followUp, reading.unsure);
    if (ops.length === 0) return undefined;
    const problems: string[] = [];
    for (const op of ops) {
      const r = await this.perform(op);
      if (r.error !== undefined) problems.push(r.error);
      this.book = applyOp(this.book, op, now, r.noticeId, r.error === undefined);
    }
    const err = writeBook(this.file, this.book);
    if (err !== undefined) problems.push(err);
    return problems.length === 0 ? undefined : `alert: ${problems[0] ?? ""}`;
  }

  private async perform(op: AlertOp): Promise<{ noticeId?: string; error?: string }> {
    if (op.op === "raise") return this.post(op.alert.key, op.alert);
    if (op.followUp !== undefined) {
      const r = await this.post(op.key, op.followUp);
      return r.error === undefined ? {} : r;
    }
    if (op.raised.noticeId === undefined) return {};
    const r = await run(BEAGLECTL, ["notice", "withdraw", "--id", op.raised.noticeId], { timeoutMs: 20_000 });
    return r.code === 0 ? {} : { error: r.stderr.trim() || "notice withdraw failed" };
  }

  private async post(key: string, a: { title: string; summary: string; severity: string }): Promise<{ noticeId?: string; error?: string }> {
    const r = await run(BEAGLECTL, [
      "notice", "post", "--scope", "host", "--key", noticeKey(this.view, key), "--kind", "update",
      "--severity", a.severity, "--demand", "outcome", "--category", `fleet-views.${this.view}`,
      "--title", a.title.slice(0, 200), "--summary", a.summary.slice(0, 200), "--json",
    ], { timeoutMs: 20_000 });
    if (r.code !== 0) return { error: r.stderr.trim() || "notice post failed" };
    const v = parseJson(r.stdout);
    const id = str(rec(isRecord(v) ? v : undefined, "notice"), "id");
    return id === undefined ? {} : { noticeId: id };
  }
}
