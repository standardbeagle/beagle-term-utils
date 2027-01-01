// The probe as the hosts run it, on a made-up home: a sign-in that is not there is none, one that cannot be read is said.
// Every token here is past its end, so nothing is asked of a provider.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readProbeOutput } from "./collect.ts";
import type { ProbeResult } from "./probe.ts";

const PROBE = fileURLToPath(new URL("./probe.ts", import.meta.url));
const SECRET = "sk-made-up-secret";
/** Root reads a file whatever its mode. */
const noModes = process.getuid?.() === 0 ? "runs as root" : false;

const creds = JSON.stringify({ claudeAiOauth: { accessToken: SECRET, expiresAt: 1 } });
const state = (id: string): string => JSON.stringify({ oauthAccount: { accountUuid: id, emailAddress: `${id}@example.com` } });

/** What the probe says of a home with these files; `locked` paths have no permissions. */
function probeHome(files: Readonly<Record<string, string>>, locked: readonly string[] = []): { accounts: string[]; unread: string[]; out: string } {
  const home = mkdtempSync(join(tmpdir(), "probe-home-"));
  try {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(home, path)), { recursive: true });
      writeFileSync(join(home, path), text);
    }
    for (const path of locked) chmodSync(join(home, path), 0);
    const { CLAUDE_ACCOUNTS_DIR: _dir, ...env } = process.env;
    const r = spawnSync(process.execPath, [PROBE], { env: { ...env, HOME: home, AI_USAGE_PROBE_RUN: "1" }, encoding: "utf8" });
    const read = readProbeOutput("box", r.status, r.stdout, r.stderr, false);
    assert.equal(read.error, undefined);
    const result: ProbeResult | undefined = read.result;
    // A test run on WSL has real Windows profiles beside the made-up home.
    return {
      accounts: (result?.accounts ?? []).filter((a) => a.where !== "win").map((a) => `${a.where} ${a.id}`),
      unread: (result?.unread ?? []).filter((u) => u.where !== "win").map((u) => `${u.where} ${u.tool ?? ""} ${u.path.slice(home.length)}: ${u.error}`),
      out: r.stdout + r.stderr,
    };
  } finally {
    for (const path of locked) chmodSync(join(home, path), 0o700);
    rmSync(home, { recursive: true, force: true });
  }
}

test("no sign-in files: no accounts and nothing unread; a file where a folder would be is the same", () => {
  for (const files of [{}, { ".claude": "", ".claude-accounts": "", ".cli-proxy-api": "" }]) {
    const { accounts, unread } = probeHome(files);
    assert.deepEqual([accounts, unread], [[], []]);
  }
});

test("half-written JSON is said for its place, without its content; the other sign-ins are still read", () => {
  const half = `{"claudeAiOauth":{"accessToken":"${SECRET}`;
  const { accounts, unread, out } = probeHome({
    ".claude/.credentials.json": half,
    ".claude-accounts/second/.credentials.json": creds,
    ".claude-accounts/second/.claude.json": state("two"),
    ".codex/auth.json": SECRET,
    ".cli-proxy-api/codex-a.json": half,
    ".gemini/antigravity-cli/antigravity-oauth-token": "",
    ".local/share/opencode/auth.json": `["${SECRET}"]`,
  });
  assert.deepEqual(accounts, ["acct:second claude:two"]);
  assert.deepEqual(unread.sort(), [
    "cliproxy codex /.cli-proxy-api/codex-a.json: not valid JSON",
    "opencode opencode /.local/share/opencode/auth.json: not a JSON object",
    "wsl agy /.gemini/antigravity-cli/antigravity-oauth-token: not valid JSON",
    "wsl claude /.claude/.credentials.json: not valid JSON",
    "wsl codex /.codex/auth.json: not valid JSON",
  ]);
  assert.doesNotMatch(out, /sk-made/);
});

test("no permission: the file, the accounts folder and the CLIProxyAPI folder are each said, and the probe still answers", { skip: noModes }, () => {
  const { accounts, unread } = probeHome({
    ".claude/.credentials.json": creds,
    ".claude.json": state("one"),
    ".codex/auth.json": "{}",
    ".claude-accounts/second/.credentials.json": creds,
    ".cli-proxy-api/codex-a.json": "{}",
  }, [".codex/auth.json", ".claude-accounts", ".cli-proxy-api"]);
  assert.deepEqual(accounts, ["wsl claude:one"]);
  assert.deepEqual(unread.sort(), [
    "cliproxy codex /.cli-proxy-api: EACCES",
    "wsl claude /.claude-accounts: EACCES",
    "wsl codex /.codex/auth.json: EACCES",
  ]);
});

test("Claude's state file: unreadable, no account under the token's hash; not there, the hash is all there is", () => {
  const broken = probeHome({ ".claude/.credentials.json": creds, ".claude.json": "{" });
  assert.deepEqual([broken.accounts, broken.unread], [[], ["wsl claude /.claude.json: not valid JSON"]]);
  const none = probeHome({ ".claude/.credentials.json": creds });
  assert.match(none.accounts.join(), /^wsl claude:[0-9a-f]{12}$/);
  assert.deepEqual(none.unread, []);
});
