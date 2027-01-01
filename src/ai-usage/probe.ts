// ai-usage's per-host probe. It is piped over ssh to `node --input-type=module-typescript -` on every fleet host, so it
// imports node builtins only. It reads that host's sign-ins (its WSL home and the Windows profiles beside it), asks
// each vendor's own usage endpoint how much of each window is used, and prints JSON on stdout.
//
// Tokens never leave the host: the probe uses them where they are and prints only account ids, emails, plans and
// percentages. It never refreshes a token. Refresh tokens rotate, so a refresh here would sign out the CLI that owns
// the login; an expired access token is reported as "unknown until <tool> next refreshes it".

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { hostname, homedir } from "node:os";
import { join } from "node:path";

export type Tool = "claude" | "codex" | "agy" | "opencode";

export interface UsageWindow {
  readonly name: string;
  /** Percent of the window used, 0..100. */
  readonly usedPct?: number;
  /** Epoch ms. */
  readonly resetsAt?: number;
  /** A balance or count left, already formatted ("$12.40"). */
  readonly remaining?: string;
  readonly note?: string;
  /** Set on a limit that covers only part of the account (Claude's weekly Fable allowance: "fable"). Running one out
   * stops that part, not the account, so it never decides how much the account has left. */
  readonly scope?: string;
}

export interface Account {
  readonly tool: Tool;
  /** Stable and not secret: the vendor's account id, or a short hash of an API key. Equal ids are one account. */
  readonly id: string;
  readonly label: string;
  readonly plan?: string;
  /** Where on the host the sign-in lives ("wsl", "win", "cliproxy", "opencode"). */
  readonly where: string;
  /** Claude: when this sign-in ends for good and somebody has to sign in again. */
  readonly loginEndsAt?: number;
  readonly windows: readonly UsageWindow[];
  readonly error?: string;
  /** How long the refusal in `error` asked to be left alone (Retry-After). A length, not a moment: hosts' clocks differ. */
  readonly retryAfterMs?: number;
}

/** A sign-in file, or a folder of them, that is there and could not be read: whether anyone is signed in there is not
 * known. One that is not there is no sign-in, and is not listed. */
export interface Unread {
  /** As Account.where. */
  readonly where: string;
  /** Whose sign-in it is; absent for the folder of Windows profiles, which holds every tool's. */
  readonly tool?: Tool;
  readonly path: string;
  /** The system's error code or what is wrong with the JSON; never the file's content, nor the parser's words, which quote it. */
  readonly error: string;
}

export interface ProbeResult {
  readonly machineId: string;
  readonly hostname: string;
  readonly accounts: readonly Account[];
  /** Absent when everything that is there was read. */
  readonly unread?: readonly Unread[];
}

type J = Readonly<Record<string, unknown>>;

const TIMEOUT_MS = 20_000;

function isJ(v: unknown): v is J {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function o(v: J | undefined, k: string): J | undefined {
  const x = v?.[k];
  return isJ(x) ? x : undefined;
}
function s(v: J | undefined, k: string): string | undefined {
  const x = v?.[k];
  return typeof x === "string" && x !== "" ? x : undefined;
}
function n(v: J | undefined, k: string): number | undefined {
  const x = v?.[k];
  if (typeof x === "number" && Number.isFinite(x)) return x;
  if (typeof x === "string" && x.trim() !== "" && Number.isFinite(Number(x))) return Number(x);
  return undefined;
}
function list(v: J | undefined, k: string): J[] {
  const x = v?.[k];
  return Array.isArray(x) ? x.filter(isJ) : [];
}
/** What `read` makes of `path`; undefined when nothing is there, and when it could not be read, which goes on `unread`. */
function readAt<T>(path: string, from: Pick<Unread, "where" | "tool">, unread: Unread[], read: (path: string) => T): T | undefined {
  try {
    return read(path);
  } catch (e) {
    const code = e instanceof Error && "code" in e && typeof e.code === "string" ? e.code : undefined;
    if (code !== "ENOENT" && code !== "ENOTDIR") unread.push({ ...from, path, error: code ?? (e instanceof SyntaxError ? "not valid JSON" : "read failed") });
    return undefined;
  }
}
function readJson(path: string, from: Pick<Unread, "where" | "tool">, unread: Unread[]): J | undefined {
  const v = readAt(path, from, unread, (p): unknown => JSON.parse(readFileSync(p, "utf8")));
  if (v === undefined || isJ(v)) return v;
  unread.push({ ...from, path, error: "not a JSON object" });
  return undefined;
}
function epochMs(v: string | number | undefined): number | undefined {
  if (v === undefined) return undefined;
  if (typeof v === "number") return v < 1e12 ? v * 1000 : v;
  const t = Date.parse(v);
  return Number.isNaN(t) ? undefined : t;
}
function fingerprint(secret: string): string {
  return createHash("sha256").update(secret).digest("hex").slice(0, 12);
}
/** The claims of a JWT, unverified: only used to name the account and see when the token ends. */
function jwtClaims(token: string | undefined): J | undefined {
  const part = token?.split(".")[1];
  if (part === undefined) return undefined;
  try {
    const v: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return isJ(v) ? v : undefined;
  } catch {
    return undefined;
  }
}
function opt<K extends string, V>(key: K, v: V | undefined): Partial<Record<K, V>> {
  return v === undefined ? {} : ({ [key]: v } as Record<K, V>);
}

class HttpError extends Error {
  readonly status: number;
  readonly retryAfterMs: number | undefined;
  constructor(status: number, body: string, retryAfterMs?: number) {
    super(`HTTP ${String(status)}${body === "" ? "" : `: ${body.slice(0, 120)}`}`);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

/** A Retry-After header, seconds or a date, as a length of time; undefined when there is none, or none ahead. `now` is
 * the answer's own Date where it has one, so a host's wrong clock does not change the length. */
export function retryAfterMs(header: string | null, now: number): number | undefined {
  const v = header?.trim() ?? "";
  const ms = /^\d+$/.test(v) ? Number(v) * 1000 : Date.parse(v) - now;
  return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}

async function http(url: string, headers: Record<string, string>, body?: unknown): Promise<J> {
  const res = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: { "User-Agent": "fleet-views-ai-usage", ...headers, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  if (!res.ok) throw new HttpError(res.status, text.replace(/\s+/g, " ").trim(), retryAfterMs(res.headers.get("retry-after"), Date.parse(res.headers.get("date") ?? "") || Date.now()));
  const v: unknown = JSON.parse(text);
  if (!isJ(v)) throw new Error("the usage answer is not a JSON object");
  return v;
}

function errText(e: unknown): string {
  if (e instanceof HttpError && (e.status === 401 || e.status === 403)) return `${e.message} (sign-in rejected)`;
  return e instanceof Error ? e.message : String(e);
}

/** The error is of a token past its end, which was never tried. */
export const isExpired = (error: string): boolean => error.startsWith("access token expired");

/** The provider refused the lookup as too frequent; the sign-in and its sessions are fine. */
export const isLimited = (error: string | undefined): boolean => error?.startsWith("HTTP 429") === true;
const NO_LIMITS = "the usage answer holds no limits";
/** The provider answered, without a single limit in it: nothing was read, and asking again at once would not help. */
export const isEmptyAnswer = (error: string | undefined): boolean => error?.startsWith(NO_LIMITS) === true;
/** What such an answer held instead: its field names, never a value. */
function emptyAnswer(usage: J): string {
  const fields = Object.entries(usage).map(([k, v]) => (v === null ? `${k} (null)` : k));
  return `${NO_LIMITS}; its fields: ${fields.length === 0 ? "none" : fields.join(", ").slice(0, 400)}`;
}
/** z.ai's refusal in English: it answers in Chinese whatever language is asked for. One not known here is quoted, and said to be Chinese. */
export function zaiRefusal(msg: string): string {
  if (msg.includes("不存在coding plan")) return "z.ai has no GLM coding plan for this key";
  return /\p{Script=Han}/u.test(msg) ? `z.ai refused the usage lookup; its reason, in Chinese: ${msg}` : msg;
}
/** The collection said not to ask for this account now (gate.ts). */
export const NOT_ASKED = "not asked again yet";

/** Said by every ai-usage back to the first: hosts run different versions and match its start, so its words stay (errorWords says it to people). */
const expired = (tool: string, atMs: number | undefined): string | undefined =>
  atMs !== undefined && atMs < Date.now()
    ? `access token expired ${new Date(atMs).toISOString().slice(0, 16)}Z; no new reading until ${tool} next refreshes it`
    : undefined;

// ── Claude ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const CLAUDE_WINDOWS: Readonly<Record<string, string>> = {
  five_hour: "5h",
  seven_day: "week",
  seven_day_opus: "week · Opus",
  seven_day_sonnet: "week · Sonnet",
};

export function claudeWindows(usage: J): UsageWindow[] {
  const out: UsageWindow[] = [...claudeLegacyWindows(usage), ...claudeScopedLimits(usage)];
  return out;
}

/**
 * The limits that cover one model, from the answer's `limits` list: a `weekly_scoped` entry per model with its own
 * allowance ("Fable": at most a share of the week), reset on the weekly reset but spent and refilled on its own, which
 * is why a Fable reset and a full reset are different things. The `seven_day_*` keys carry none of them.
 */
export function claudeScopedLimits(usage: J): UsageWindow[] {
  const limits = Array.isArray(usage["limits"]) ? usage["limits"].filter(isJ) : [];
  const shares = Array.isArray(usage["weekly_scoped_shares"]) ? usage["weekly_scoped_shares"].filter(isJ) : [];
  const out: UsageWindow[] = [];
  limits.forEach((l, i) => {
    if (s(l, "kind") !== "weekly_scoped") return;
    const used = n(l, "percent");
    if (used === undefined) return;
    const model = o(o(l, "scope"), "model");
    const label = s(model, "display_name") ?? s(l, "scope_key") ?? "scoped";
    const share = n(shares.find((x) => n(x, "limit_index") === i), "allowance_percent_of_weekly");
    out.push({
      name: `${label} · week`,
      usedPct: used,
      scope: s(l, "scope_key") ?? label.toLowerCase(),
      ...opt("resetsAt", epochMs(s(l, "resets_at"))),
      ...opt("note", share === undefined ? undefined : `at most ${String(share)}% of the week`),
    });
  });
  return out;
}

function claudeLegacyWindows(usage: J): UsageWindow[] {
  const out: UsageWindow[] = [];
  for (const [key, v] of Object.entries(usage)) {
    if (!isJ(v)) continue;
    const used = n(v, "utilization");
    if (used === undefined) continue;
    const locked = s(v, "locked_reason");
    out.push({
      name: CLAUDE_WINDOWS[key] ?? key.replace(/_/g, " "),
      usedPct: used,
      ...opt("resetsAt", epochMs(s(v, "resets_at"))),
      ...opt("note", locked === undefined ? undefined : `locked: ${locked}`),
    });
  }
  return out;
}

/** A Claude Code sign-in: its config dir (credentials) and the state file beside it (the account's id and email). The
 * default one is ~/.claude with ~/.claude.json; one under CLAUDE_CONFIG_DIR keeps both in that dir. */
export interface ClaudeConfig {
  readonly dir: string;
  readonly state: string;
  readonly where: string;
}

/** The per-account config dirs: every dir in $CLAUDE_ACCOUNTS_DIR (default ~/.claude-accounts), each run as
 * CLAUDE_CONFIG_DIR=<that dir>. Its place is "acct:<dir name>", so a launcher can find the dir an account lives in. */
export function claudeConfigs(home: string, where: string, accountsDir?: string, unread: Unread[] = []): ClaudeConfig[] {
  const out: ClaudeConfig[] = [{ dir: join(home, ".claude"), state: join(home, ".claude.json"), where }];
  if (accountsDir === undefined) return out;
  const dirs = readAt(accountsDir, { where, tool: "claude" }, unread, (p) => readdirSync(p, { withFileTypes: true })) ?? [];
  for (const name of dirs.filter((d) => d.isDirectory()).map((d) => d.name).sort()) {
    if (!/^[A-Za-z0-9_-]+$/.test(name)) continue;
    const dir = join(accountsDir, name);
    out.push({ dir, state: join(dir, ".claude.json"), where: `acct:${name}` });
  }
  return out;
}

export async function claude(c: ClaudeConfig, unread: Unread[] = []): Promise<Account | undefined> {
  const where = c.where;
  const from = { where, tool: "claude" as const };
  const creds = o(readJson(join(c.dir, ".credentials.json"), from, unread), "claudeAiOauth");
  const token = s(creds, "accessToken");
  if (token === undefined) return undefined;
  const before = unread.length;
  const acct = o(readJson(c.state, from, unread), "oauthAccount");
  const known = s(acct, "accountUuid") ?? s(creds, "accountUuid");
  // The account's id is in the state file that could not be read: under the token's hash it would be a second account.
  if (known === undefined && unread.length > before) return undefined;
  const id = known ?? fingerprint(token);
  // "default_claude_max_20x" under subscriptionType "max": the plan is "max 20x".
  const tier = s(creds, "rateLimitTier")?.replace(/^default_claude_(max_)?/, "").replace(/_/g, " ");
  const base = {
    tool: "claude" as const,
    id: `claude:${id}`,
    label: s(acct, "emailAddress") ?? id.slice(0, 8),
    ...opt("plan", [s(creds, "subscriptionType"), tier].filter((x) => x !== undefined).join(" ") || undefined),
    where,
    ...opt("loginEndsAt", n(creds, "refreshTokenExpiresAt")),
  };
  const stale = expired("Claude Code", n(creds, "expiresAt"));
  if (stale !== undefined) return { ...base, windows: [], error: stale };
  const skip = skipped();
  if (skip.includes("*") || skip.includes(base.id)) return { ...base, windows: [], error: NOT_ASKED };
  // One account can be signed in twice on a host (WSL and Windows): one lookup answers for both.
  const asked = lookups.get(base.id) ?? http("https://api.anthropic.com/api/oauth/usage", {
    Authorization: `Bearer ${token}`,
    "anthropic-beta": "oauth-2025-04-20",
  });
  lookups.set(base.id, asked);
  try {
    const usage = await asked;
    const windows = claudeWindows(usage);
    return windows.length > 0 ? { ...base, windows } : { ...base, windows, error: emptyAnswer(usage) };
  } catch (e) {
    return { ...base, windows: [], error: errText(e), ...opt("retryAfterMs", e instanceof HttpError ? e.retryAfterMs : undefined) };
  }
}

const lookups = new Map<string, Promise<J>>();

/** The Claude accounts not to ask for, set by the line collect.ts puts before this file's source. */
function skipped(): readonly string[] {
  const v: unknown = Reflect.get(globalThis, "AI_USAGE_SKIP");
  return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
}

// ── Codex / ChatGPT ─────────────────────────────────────────────────────────────────────────────────────────────────

function windowName(seconds: number | undefined): string {
  if (seconds === undefined) return "window";
  if (seconds % 604_800 === 0) return seconds === 604_800 ? "week" : `${String(seconds / 604_800)}w`;
  if (seconds % 86_400 === 0) return `${String(seconds / 86_400)}d`;
  return `${String(Math.round(seconds / 3600))}h`;
}

export function codexWindows(d: J): UsageWindow[] {
  const out: UsageWindow[] = [];
  const add = (prefix: string, rl: J | undefined): void => {
    for (const key of ["primary_window", "secondary_window"]) {
      const w = o(rl, key);
      if (w === undefined) continue;
      const name = windowName(n(w, "limit_window_seconds"));
      out.push({
        name: prefix === "" ? name : `${name} · ${prefix}`,
        ...opt("usedPct", n(w, "used_percent")),
        ...opt("resetsAt", epochMs(n(w, "reset_at"))),
        ...opt("note", rl?.["limit_reached"] === true ? "limit reached" : undefined),
      });
    }
  };
  add("", o(d, "rate_limit"));
  for (const extra of list(d, "additional_rate_limits")) add(s(extra, "limit_name") ?? "extra", o(extra, "rate_limit"));
  const models = o(d, "model_usage");
  for (const [model, u] of Object.entries(models ?? {})) {
    if (!isJ(u) || u["available"] !== false) continue;
    out.push({ name: `model ${model}`, note: u["credits_would_enable"] === true ? "unavailable; credits would enable it" : "unavailable" });
  }
  return out;
}

interface CodexLogin {
  readonly access: string;
  readonly accountId?: string;
  readonly idToken?: string;
  readonly email?: string;
  readonly plan?: string;
  readonly expiresAt?: number;
  readonly where: string;
  readonly owner: string;
}

async function codexAccount(l: CodexLogin): Promise<Account> {
  const claims = jwtClaims(l.idToken);
  const auth = o(claims, "https://api.openai.com/auth");
  const accountId = l.accountId ?? s(auth, "chatgpt_account_id") ?? fingerprint(l.access);
  const base = {
    tool: "codex" as const,
    id: `codex:${accountId}`,
    label: l.email ?? s(claims, "email") ?? accountId.slice(0, 8),
    ...opt("plan", l.plan ?? s(auth, "chatgpt_plan_type")),
    where: l.where,
  };
  const stale = expired(l.owner, l.expiresAt ?? epochMs(n(jwtClaims(l.access), "exp")));
  if (stale !== undefined) return { ...base, windows: [], error: stale };
  try {
    const d = await http("https://chatgpt.com/backend-api/wham/usage", {
      Authorization: `Bearer ${l.access}`,
      "User-Agent": "codex-cli",
      ...(l.accountId === undefined ? {} : { "ChatGPT-Account-Id": l.accountId }),
    });
    return { ...base, ...opt("plan", base.plan ?? s(d, "plan_type")), windows: codexWindows(d) };
  } catch (e) {
    return { ...base, windows: [], error: errText(e) };
  }
}

function codexLogins(home: string, where: string, unread: Unread[]): CodexLogin[] {
  const out: CodexLogin[] = [];
  const tokens = o(readJson(join(home, ".codex", "auth.json"), { where, tool: "codex" }, unread), "tokens");
  const access = s(tokens, "access_token");
  if (access !== undefined) {
    out.push({ access, ...opt("accountId", s(tokens, "account_id")), ...opt("idToken", s(tokens, "id_token")), where, owner: "codex" });
  }
  // CLIProxyAPI's ChatGPT logins, one file per account.
  if (where === "wsl") {
    const dir = join(home, ".cli-proxy-api");
    const from = { where: "cliproxy", tool: "codex" as const };
    for (const f of (readAt(dir, from, unread, (p) => readdirSync(p)) ?? []).filter((x) => x.startsWith("codex-") && x.endsWith(".json"))) {
      const c = readJson(join(dir, f), from, unread);
      const tok = s(c, "access_token");
      if (tok === undefined || c?.["disabled"] === true) continue;
      out.push({
        access: tok,
        ...opt("accountId", s(c, "account_id")),
        ...opt("idToken", s(c, "id_token")),
        ...opt("email", s(c, "email")),
        ...opt("plan", s(c, "plan_type")),
        ...opt("expiresAt", epochMs(s(c, "expired"))),
        where: "cliproxy",
        owner: "CLIProxyAPI",
      });
    }
  }
  return out;
}

// ── agy (Antigravity) ───────────────────────────────────────────────────────────────────────────────────────────────

export function agyWindows(models: J): UsageWindow[] {
  // Models share quota pools; a pool is reported once per family, at its most-used model and soonest reset.
  const pools = new Map<string, { left: number; resetsAt?: number }>();
  for (const [id, m] of Object.entries(models)) {
    if (!isJ(m)) continue;
    const q = o(m, "quotaInfo");
    const left = n(q, "remainingFraction");
    const resetsAt = epochMs(s(q, "resetTime"));
    if (left === undefined || resetsAt === undefined) continue;
    const family = id.startsWith("claude") ? "Claude models" : id.startsWith("gemini") ? "Gemini models" : "other models";
    const p = pools.get(family);
    pools.set(family, {
      left: Math.min(left, p?.left ?? 1),
      resetsAt: Math.min(resetsAt, p?.resetsAt ?? Infinity),
    });
  }
  return [...pools.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, p]) => ({ name, usedPct: Math.round((1 - p.left) * 1000) / 10, ...opt("resetsAt", p.resetsAt) }));
}

async function agy(home: string, where: string, unread: Unread[]): Promise<Account | undefined> {
  const file = readJson(join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token"), { where, tool: "agy" }, unread);
  const tok = o(file, "token");
  const access = s(tok, "access_token");
  if (access === undefined) return undefined;
  const email = s(file, "id_token_email");
  const base = { tool: "agy" as const, id: `agy:${email ?? fingerprint(access)}`, label: email ?? "agy", where };
  const stale = expired("agy", epochMs(s(tok, "expiry")));
  if (stale !== undefined) return { ...base, windows: [], error: stale };
  const h = { Authorization: `Bearer ${access}`, "User-Agent": "antigravity" };
  try {
    const load = await http("https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist", h, { metadata: { ideType: "ANTIGRAVITY" } });
    const proj = load["cloudaicompanionProject"];
    const project = typeof proj === "string" ? proj : isJ(proj) ? s(proj, "id") : undefined;
    const d = await http("https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels", h, project === undefined ? {} : { project });
    return {
      ...base,
      ...opt("plan", s(o(load, "paidTier"), "name") ?? s(o(load, "currentTier"), "name")),
      windows: agyWindows(o(d, "models") ?? {}),
    };
  } catch (e) {
    return { ...base, windows: [], error: errText(e) };
  }
}

// ── opencode's subscriptions and balances ──────────────────────────────────────────────────────────────────

const GO_SLOTS = ["opencode-go", "opencode-go-2", "opencode-go-3"];

async function opencode(home: string, unread: Unread[]): Promise<Account[]> {
  const auth = readJson(join(home, ".local", "share", "opencode", "auth.json"), { where: "opencode", tool: "opencode" }, unread);
  if (auth === undefined) return [];
  const key = (name: string): string | undefined => s(o(auth, name), "key");
  const jobs: Promise<Account>[] = [];
  const add = (label: string, secret: string, plan: string | undefined, f: () => Promise<UsageWindow[]>): void => {
    const base = { tool: "opencode" as const, id: `opencode:${label}:${fingerprint(secret)}`, label, ...opt("plan", plan), where: "opencode" };
    jobs.push(f().then(
      (windows) => (windows.length > 0 ? { ...base, windows } : { ...base, windows, error: "no usage reported (no active plan?)" }),
      (e: unknown) => ({ ...base, windows: [], error: errText(e) }),
    ));
  };

  for (const slot of GO_SLOTS) {
    const k = key(slot);
    if (k === undefined) continue;
    add(slot, k, "Go", async () => {
      const usage = o(await http("https://opencode.ai/zen/go/v1/usage", { Authorization: `Bearer ${k}` }), "usage") ?? {};
      return Object.entries(usage).filter((e): e is [string, J] => isJ(e[1])).map(([w, v]) => ({
        name: w,
        ...opt("usedPct", n(v, "percent")),
        ...opt("resetsAt", epochMs(s(v, "resetsAt") ?? n(v, "resetsAt"))),
        // At 100% the gateway keeps serving on overage billing (verified 2026-09-12).
        ...opt("note", s(v, "status") === "rate-limited" ? "plan window spent; overage billing still serves" : undefined),
      }));
    });
  }

  const zaiKey = key("zai-coding-plan");
  if (zaiKey !== undefined) {
    add("zai-coding-plan", zaiKey, "GLM coding plan", async () => {
      const r = await http("https://api.z.ai/api/monitor/usage/quota/limit", { Authorization: zaiKey, "Accept-Language": "en-US,en" });
      // A refusal is HTTP 200 with success:false ("当前用户不存在coding plan": this user has no coding plan).
      if (r["success"] === false) {
        const msg = s(r, "msg") ?? "refused";
        throw new Error(zaiRefusal(msg));
      }
      const d = o(r, "data");
      return list(d, "limits").map((l) => ({
        name: (s(l, "type") ?? "limit").toLowerCase().replace(/_/g, " "),
        ...opt("usedPct", n(l, "percentage")),
        ...opt("resetsAt", epochMs(n(l, "nextResetTime"))),
      }));
    });
  }

  const deepseek = key("deepseek");
  if (deepseek !== undefined) {
    add("deepseek", deepseek, "pay as you go", async () => {
      const d = await http("https://api.deepseek.com/user/balance", { Authorization: `Bearer ${deepseek}` });
      const bal = n(list(d, "balance_infos")[0], "total_balance");
      return bal === undefined ? [] : [{ name: "balance", remaining: `$${bal.toFixed(2)}` }];
    });
  }

  // opencode's own ChatGPT sign-in is a Codex account like any other.
  const oa = o(auth, "openai");
  const access = s(oa, "access");
  const results = await Promise.all(jobs);
  if (access !== undefined) {
    results.push(await codexAccount({
      access,
      ...opt("accountId", s(oa, "accountId")),
      ...opt("expiresAt", n(oa, "expires")),
      where: "opencode",
      owner: "opencode",
    }));
  }
  return results;
}

// ── the host ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** This host's homes: its own, and on WSL each Windows profile beside it. */
function homes(unread: Unread[]): { readonly home: string; readonly where: string }[] {
  const out = [{ home: homedir(), where: "wsl" }];
  const users = "/mnt/c/Users";
  // Not there: not WSL, or C: not mounted.
  for (const u of readAt(users, { where: "win" }, unread, (p) => readdirSync(p)) ?? []) {
    if (["Public", "Default", "Default User", "All Users", "desktop.ini"].includes(u)) continue;
    out.push({ home: join(users, u), where: "win" });
  }
  return out;
}

function machineId(): string {
  try {
    return readFileSync("/etc/machine-id", "utf8").trim();
  } catch {
    return hostname();
  }
}

export async function probe(): Promise<ProbeResult> {
  const jobs: Promise<Account | Account[] | undefined>[] = [];
  const unread: Unread[] = [];
  const accountsDir = process.env["CLAUDE_ACCOUNTS_DIR"] ?? join(homedir(), ".claude-accounts");
  for (const { home, where } of homes(unread)) {
    const configs = claudeConfigs(home, where, where === "wsl" ? accountsDir : undefined, unread);
    jobs.push(...configs.map((c) => claude(c, unread)), agy(home, where, unread), ...codexLogins(home, where, unread).map(codexAccount));
    if (where === "wsl") jobs.push(opencode(home, unread));
  }
  const accounts = (await Promise.all(jobs)).flat().filter((a): a is Account => a !== undefined);
  return { machineId: machineId(), hostname: hostname(), accounts, ...(unread.length === 0 ? {} : { unread }) };
}

if (process.argv[1] === "-" || process.env["AI_USAGE_PROBE_RUN"] === "1") {
  process.stdout.write(`${JSON.stringify(await probe())}\n`);
}
