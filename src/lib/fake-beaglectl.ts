// For tests: a stand-in beaglectl (FLEET_VIEWS_BEAGLECTL) that logs every call and answers from files, so a view can
// run end to end with no BeagleTerm. Not used by the views themselves.

import { chmodSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface FakeBeaglectl {
  readonly dir: string;
  readonly bin: string;
  readonly log: string;
  /** Every call so far, one argument list per line, joined by spaces (a newline in an argument as \\n). */
  calls(): string[];
}

/**
 * `statusHelp` is what `beaglectl status --help` prints: a build with the status bar names `status set`, an older one
 * prints its terminal-status usage. `top` is what `fleet top --json` answers.
 */
export function fakeBeaglectl(opts: { readonly statusHelp: "new" | "old"; readonly top: unknown }): FakeBeaglectl {
  return fakeWith(opts);
}

/**
 * The same, and `surface wait` answers from `<dir>/events.json` once it is written (the file is consumed), so a test
 * can press a panel's button or close it; with no file it waits a second and answers no events.
 */
export function fakeBeaglectlWithEvents(opts: { readonly statusHelp: "new" | "old"; readonly top: unknown }): FakeBeaglectl & {
  press(events: readonly object[]): void;
} {
  const fake = fakeWith({ ...opts, events: true });
  return { ...fake, press: (events) => { writeFileSync(join(fake.dir, "events.tmp"), JSON.stringify({ events })); renameSync(join(fake.dir, "events.tmp"), join(fake.dir, "events.json")); } };
}

function fakeWith(opts: { readonly statusHelp: "new" | "old"; readonly top: unknown; readonly events?: boolean }): FakeBeaglectl {
  const dir = mkdtempSync(join(tmpdir(), "fleet-views-test-"));
  const log = join(dir, "calls.log");
  const top = join(dir, "top.json");
  writeFileSync(top, JSON.stringify(opts.top));
  writeFileSync(log, "");
  const help = opts.statusHelp === "new"
    ? "usage: beaglectl status set <key> <text> [--title t] [--tone ok|warn|bad|info] [--click cmd]\\n       beaglectl status clear <key>"
    : "beaglectl status                  Terminal status (cwd, git, running state)";
  const bin = join(dir, "beaglectl");
  writeFileSync(bin, `#!/usr/bin/env bash
args="$*"
printf '%s\\n' "\${args//$'\\n'/\\\\n}" >> ${JSON.stringify(log)}
case "$*" in
  "status --help") printf '${help}\\n' ;;
  "fleet top --json") cat ${JSON.stringify(top)} ;;
  "surface wait"*) ${opts.events === true
    ? `f=${JSON.stringify(join(dir, "events.json"))}; if [ -f "$f" ]; then cat "$f"; rm -f "$f"; else sleep 1; echo '{"events":[]}'; fi`
    : "exec sleep 600"} ;;
  *) echo '{}' ;;
esac
`);
  chmodSync(bin, 0o755);
  return {
    dir,
    bin,
    log,
    calls: () => readFileSync(log, "utf8").split("\n").filter((l) => l !== ""),
  };
}

/** fleet top's answer with one task of `repo`, running, and one waiting. */
export function topWith(repo: string, now: number): unknown {
  const base = { machine: "runner3", queue: "default", kind: "test", source: "tman", repo, labels: { kind: "test", repo } };
  return {
    machines: [{ name: "runner3", state: "ok" }],
    allocations: [
      { ...base, id: "r1", state: "running", queuedAt: now - 60_000, admittedAt: now - 50_000, labels: { ...base.labels, agent: "unit" } },
      { ...base, id: "w1", state: "waiting", position: 1, queuedAt: now - 30_000, labels: { ...base.labels, agent: "lint" } },
    ],
  };
}
