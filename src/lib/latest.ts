// A view's latest model on disk, so `<view> --open` (the status item's click) can show it at once instead of waiting
// for a collection of its own (ai-usage's reads every host over ssh: seconds, up to a minute for a slow host).
//
//   ~/.cache/fleet-views/<view>.latest.json   (XDG_CACHE_HOME respected)
//   { "v": 1, "code": <CODE_STAMP of the writer>, "at": <ms collected>, "model": <the view's model> }
//
// Every collection writes it (the --status watcher's every few minutes, any other run's too); --open reads it, shows it
// marked with its age and as refreshing, then collects. Written atomically, so a reader never sees half a file.
//
// A watcher runs the code it was started with, also after an update, and its model may lack what this code reads from it.
// So a file that other code wrote reads as none.

import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isRecord, parseJson } from "./json.ts";

/** Which code this is: a hash of the sources in `src`, without the tests (there is no build and no version to go by). */
export function codeStamp(src: string): string {
  const hash = createHash("sha256");
  for (const file of readdirSync(src, { recursive: true, encoding: "utf8" }).sort()) {
    if (file.endsWith(".ts") && !file.endsWith(".test.ts")) hash.update(`${file}\0`).update(readFileSync(join(src, file))).update("\0");
  }
  return hash.digest("hex").slice(0, 16);
}

/** This process's code. Taken as it starts: later the files may be a newer version than the one that runs. */
export const CODE_STAMP = codeStamp(join(import.meta.dirname, ".."));

export function latestFile(view: string, env: NodeJS.ProcessEnv = process.env): string {
  const base = env["XDG_CACHE_HOME"] ?? "";
  return join(base === "" ? join(homedir(), ".cache") : base, "fleet-views", `${view}.latest.json`);
}

/** Never throws: the file is a convenience, and a full or read-only disk must not stop the view. */
export function writeLatest(file: string, model: unknown, at: number): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${String(process.pid)}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ v: 1, code: CODE_STAMP, at, model })}\n`, { mode: 0o600 });
    renameSync(tmp, file);
  } catch {
    // The next click collects from scratch, as before.
  }
}

/** The model and when it was collected, or undefined when there is none that this code wrote and the view recognises. */
export function readLatest<M>(file: string, parse: (v: unknown) => M | undefined): { readonly model: M; readonly at: number } | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  const v = parseJson(text);
  if (!isRecord(v) || v["v"] !== 1 || v["code"] !== CODE_STAMP || typeof v["at"] !== "number") return undefined;
  const model = parse(v["model"]);
  return model === undefined ? undefined : { model, at: v["at"] };
}
