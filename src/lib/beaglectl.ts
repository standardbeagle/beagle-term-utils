// The BeagleTerm surfaces these views draw into. A surface belongs to the terminal that posts it (BEAGLE_PROCESS_TOKEN),
// is drawn above that terminal's output, and is replaced in place when the same id is posted again.

import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { isRecord, parseJson, records, str, type JsonRecord } from "./json.ts";
import { run } from "./proc.ts";

function executable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The beaglectl to run: the one on PATH (every BeagleTerm terminal has it there), else the one in the session server's
 * own directory. A systemd timer or a cron job has no terminal's PATH, and would otherwise find none. */
export function findBeaglectl(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const given = env["FLEET_VIEWS_BEAGLECTL"];
  if (given !== undefined) return given;
  if ((env["PATH"] ?? "").split(delimiter).some((d) => d !== "" && executable(join(d, "beaglectl")))) return "beaglectl";
  const instance = env["BEAGLETERM_INSTANCE"] ?? "";
  const own = join(home, instance === "" || instance === "default" ? ".beagle-term" : `.beagle-term-${instance}`, "beaglectl");
  return executable(own) ? own : "beaglectl";
}

export const BEAGLECTL = findBeaglectl();

/** Whether this process runs in a BeagleTerm terminal, which is what a surface needs. */
export function inBeagleTerm(): boolean {
  return (process.env["BEAGLE_PROCESS_TOKEN"] ?? "") !== "";
}

/** Show (or replace) an HTML panel above this terminal: the page `html` plus whatever else the page is sent as its
 * data (page.ts). Returns the error text, or undefined on success. */
export async function postFrame(id: string, title: string, html: string, data: object = {}): Promise<string | undefined> {
  const r = await run(
    BEAGLECTL,
    ["surface", "post", id, "--kind", "frame", "--placement", "panel", "--title", title, "--data", "-"],
    { input: JSON.stringify({ ...data, html }), timeoutMs: 20_000 },
  );
  return r.code === 0 ? undefined : (r.stderr.trim() || `beaglectl exited ${String(r.code)}`);
}

/** Pin (or replace) a one-line markdown note above this terminal. Returns the error text, or undefined. */
export async function pinNote(id: string, title: string, markdown: string): Promise<string | undefined> {
  const r = await run(BEAGLECTL, ["surface", "pin", "-", "--id", id, "--title", title], { input: markdown, timeoutMs: 20_000 });
  return r.code === 0 ? undefined : (r.stderr.trim() || `beaglectl exited ${String(r.code)}`);
}

export async function closeSurface(id: string): Promise<void> {
  await run(BEAGLECTL, ["surface", "close", id], { timeoutMs: 10_000 });
}

/** `beaglectl <args> --json` parsed, or an Error naming why not. */
export async function beaglectlJson(args: readonly string[], timeoutMs = 60_000): Promise<unknown> {
  const r = await run(BEAGLECTL, [...args, "--json"], { timeoutMs });
  if (r.code !== 0) {
    return new Error(`beaglectl ${args.join(" ")}: ${r.timedOut ? "timed out" : r.stderr.trim() || `exit ${String(r.code)}`}`);
  }
  const v = parseJson(r.stdout);
  return v === undefined ? new Error(`beaglectl ${args.join(" ")}: output is not JSON`) : v;
}

/** A press on one of this terminal's surfaces: a button, a page's window.beagle.action, or "dismissed". */
export interface SurfaceEvent {
  readonly surfaceId: string;
  readonly type: string;
  readonly actionId?: string;
  readonly values?: JsonRecord;
}

/**
 * Wait up to `waitS` for presses on this terminal's surfaces. No surface id on purpose: waiting on a surface by id is
 * what makes BeagleTerm treat it as a question (a review post, the terminal "needs input"); a live panel is neither.
 * Returns the events, or an Error when the wait itself failed.
 */
export async function waitSurfaceEvents(waitS: number, signal: AbortSignal): Promise<SurfaceEvent[] | Error> {
  const r = await run(BEAGLECTL, ["surface", "wait", "--wait", String(waitS), "--json"], { timeoutMs: (waitS + 30) * 1000, signal });
  const v = parseJson(r.stdout);
  if (!isRecord(v)) return new Error(r.stderr.trim() || `surface wait exited ${String(r.code)}`);
  return records(v, "events").flatMap((e): SurfaceEvent[] => {
    const surfaceId = str(e, "surfaceId");
    const type = str(e, "type");
    if (surfaceId === undefined || type === undefined) return [];
    const actionId = str(e, "actionId");
    const values = e["values"];
    return [{ surfaceId, type, ...(actionId === undefined ? {} : { actionId }), ...(isRecord(values) ? { values } : {}) }];
  });
}
