import { spawn } from "node:child_process";

export interface RunResult {
  /** The exit code; null when the program could not start, was killed, or timed out. */
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

export interface RunOptions {
  readonly input?: string;
  readonly timeoutMs?: number;
  /** Ends the program (SIGTERM) when aborted, e.g. a long wait the caller no longer needs. */
  readonly signal?: AbortSignal;
}

/** Run a program to completion, never throwing: a missing program is code null with the reason in stderr. */
export function run(cmd: string, args: readonly string[], opts: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, opts.timeoutMs ?? 60_000);
    const abort = (): void => {
      child.kill("SIGTERM");
    };
    opts.signal?.addEventListener("abort", abort, { once: true });
    if (opts.signal?.aborted === true) abort();
    child.stdout.on("data", (b: Buffer) => out.push(b));
    child.stderr.on("data", (b: Buffer) => err.push(b));
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: null, stdout: "", stderr: e.message, timedOut: false });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", abort);
      resolve({
        code: timedOut ? null : code,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
        timedOut,
      });
    });
    // A child that exits before reading its stdin raises EPIPE here; its exit code already says what happened.
    child.stdin.on("error", () => undefined);
    child.stdin.end(opts.input ?? "");
  });
}
