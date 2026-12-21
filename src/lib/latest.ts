// A view's latest model on disk, so `<view> --open` (the status item's click) can show it at once instead of waiting
// for a collection of its own (ai-usage's reads every host over ssh: seconds, up to a minute for a slow host).
//
//   ~/.cache/fleet-views/<view>.latest.json   (XDG_CACHE_HOME respected)
//   { "v": 1, "at": <ms collected>, "model": <the view's model> }
//
// Every collection writes it (the --status watcher's every few minutes, any other run's too); --open reads it, shows it
// marked with its age and as refreshing, then collects. Written atomically, so a reader never sees half a file.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isRecord, parseJson } from "./json.ts";

export function latestFile(view: string, env: NodeJS.ProcessEnv = process.env): string {
  const base = env["XDG_CACHE_HOME"] ?? "";
  return join(base === "" ? join(homedir(), ".cache") : base, "fleet-views", `${view}.latest.json`);
}

/** Never throws: the file is a convenience, and a full or read-only disk must not stop the view. */
export function writeLatest(file: string, model: unknown, at: number): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${String(process.pid)}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ v: 1, at, model })}\n`, { mode: 0o600 });
    renameSync(tmp, file);
  } catch {
    // The next click collects from scratch, as before.
  }
}

/** The model and when it was collected, or undefined when there is none the view recognises. */
export function readLatest<M>(file: string, parse: (v: unknown) => M | undefined): { readonly model: M; readonly at: number } | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  const v = parseJson(text);
  if (!isRecord(v) || v["v"] !== 1 || typeof v["at"] !== "number") return undefined;
  const model = parse(v["model"]);
  return model === undefined ? undefined : { model, at: v["at"] };
}
