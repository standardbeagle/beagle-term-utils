// The opt-in prompt hooks (shell/fleet-queue-prompt.{bash,ps1}): they run `fleet-queue --prompt` only when the
// directory or the cache changed, or the refresh interval passed, and put its segment in front of the prompt.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const SHELL = join(import.meta.dirname, "..", "..", "shell");

/** A stand-in fleet-queue that logs each call's directory and prints a segment. */
function fakeCmd(): { root: string; cmd: string; calls: () => string[] } {
  const root = mkdtempSync(join(tmpdir(), "fq-shell-"));
  mkdirSync(join(root, "cache", "fleet-views"), { recursive: true });
  mkdirSync(join(root, "a"));
  mkdirSync(join(root, "b"));
  const log = join(root, "calls.log");
  writeFileSync(log, "");
  const cmd = join(root, "fleet-queue");
  writeFileSync(cmd, `#!/usr/bin/env bash\nprintf '%s %s\\n' "$1" "\${2:-$PWD}" >> ${JSON.stringify(log)}\necho 'q:1▶'\n`);
  chmodSync(cmd, 0o755);
  return { root, cmd, calls: () => readFileSync(log, "utf8").split("\n").filter((l) => l !== "") };
}

test("the bash hook recomputes only on a new directory, a rewritten cache or the interval, and prefixes PS1", () => {
  const { root, cmd, calls } = fakeCmd();
  const cache = join(root, "cache", "fleet-views", "queue.json");
  const script = `
    PS1='\\w\\$ '
    cd ${JSON.stringify(join(root, "a"))}
    . ${JSON.stringify(join(SHELL, "fleet-queue-prompt.bash"))}
    . ${JSON.stringify(join(SHELL, "fleet-queue-prompt.bash"))}
    echo "PC=$PROMPT_COMMAND"
    echo "PS1=$PS1"
    __fq_prompt_update; __fq_prompt_update
    echo "seg=$FLEET_QUEUE_PROMPT"
    cd ../b; __fq_prompt_update; __fq_prompt_update
    echo '{}' > ${JSON.stringify(cache)}; touch -d '+5 seconds' ${JSON.stringify(cache)}; __fq_prompt_update
    __fq_prompt_at=0; __fq_prompt_update
    false; __fq_prompt_update; echo "status=$?"
  `;
  const r = spawnSync("bash", ["--norc", "--noprofile", "-i", "-c", script], {
    env: { ...process.env, HOME: root, XDG_CACHE_HOME: join(root, "cache"), FLEET_QUEUE_CMD: cmd, PROMPT_COMMAND: "" },
    encoding: "utf8",
    timeout: 20_000,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^PC=__fq_prompt_update$/m, "sourced twice, hooked once");
  assert.match(r.stdout, /^PS1=\$\{FLEET_QUEUE_PROMPT:\+\\\[\\e\[2m\\\]\$FLEET_QUEUE_PROMPT\\\[\\e\[0m\\\] \}\\w\\\$ $/m);
  assert.match(r.stdout, /^seg=q:1▶$/m);
  assert.match(r.stdout, /^status=1$/m, "the hook keeps the last command's status for the rest of the prompt");
  // a: once for two prompts; b: once for two; the rewritten cache; the interval.
  assert.deepEqual(calls().map((c) => c.split("/").pop()), ["a", "b", "b", "b"]);
});

test("the bash hook does nothing in a non-interactive shell or without fleet-queue", () => {
  const { root, cmd, calls } = fakeCmd();
  const src = `. ${JSON.stringify(join(SHELL, "fleet-queue-prompt.bash"))}; echo "PC=$PROMPT_COMMAND"`;
  const env = { ...process.env, HOME: root, FLEET_QUEUE_CMD: cmd, PROMPT_COMMAND: "" };
  assert.match(spawnSync("bash", ["--norc", "-c", src], { env, encoding: "utf8" }).stdout, /^PC=$/m);
  const missing = { ...env, FLEET_QUEUE_CMD: join(root, "nope") };
  assert.match(spawnSync("bash", ["--norc", "--noprofile", "-i", "-c", src], { env: missing, encoding: "utf8" }).stdout, /^PC=$/m);
  assert.deepEqual(calls(), []);
});

const pwsh = spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"]).status === 0;

test("the pwsh hook wraps the existing prompt, once, and recomputes only on a change", { skip: !pwsh && "no pwsh here" }, () => {
  const { root, cmd, calls } = fakeCmd();
  const ps1 = join(SHELL, "fleet-queue-prompt.ps1");
  const script = `
    function global:prompt { "MINE> " }
    Set-Location '${join(root, "a")}'
    . '${ps1}'
    . '${ps1}'
    $first = prompt; $null = prompt
    Set-Location '${join(root, "b")}'
    $second = prompt
    "first=$first"
    "second=$second"
    $global:LASTEXITCODE = 7; $null = prompt; "code=$LASTEXITCODE"
  `;
  const r = spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", script], {
    env: { ...process.env, HOME: root, XDG_CACHE_HOME: join(root, "cache"), FLEET_QUEUE_CMD: cmd },
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split("\n");
  const dim = (seg: string, inner: string): string => `\u001b[2m${seg}\u001b[0m ${inner}`;
  assert.ok(lines.includes(`first=${dim("q:1▶", "MINE> ")}`), `wraps the prompt it found, not itself:\n${r.stdout}`);
  assert.ok(lines.includes(`second=${dim("q:1▶", "MINE> ")}`), r.stdout);
  assert.match(r.stdout, /^code=7$/m, "the hook keeps $LASTEXITCODE");
  assert.deepEqual(calls().map((c) => c.split("/").pop()), ["a", "b"]);
});
