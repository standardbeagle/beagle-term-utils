// The fleet at 2026-12-21 16:00Z with the names made up: the moment the status item, tooltip, rich item, pace text,
// alerts and table are all checked against, so every surface is held to the same words for the same facts.
import { useFormats } from "../lib/formats.ts";
import { buildModel, type HostProbe, type UsageModel, withBurn } from "./model.ts";
import type { Account, UsageWindow } from "./probe.ts";

// The surfaces say times in the viewer's formats; the tests hold one.
useFormats({ locale: "en-GB", timeZone: "UTC" });

export const H = 3_600_000;
export const NOW = Date.parse("2026-12-21T16:00:00Z");

export const week = (usedPct: number, resetsAt: string): UsageWindow => ({ name: "week", usedPct, resetsAt: Date.parse(resetsAt) });
export const acct = (o: Partial<Account> & Pick<Account, "id">): Account => ({ tool: "claude", label: o.id, where: "wsl", windows: [], ...o });
export const probe = (host: string, accounts: Account[]): HostProbe => ({ host, result: { machineId: host, hostname: host, accounts } });

const ALICE_RESET = "2026-12-26T11:00:00Z";
const BOB_RESET = "2026-12-22T00:00:00Z";
const alice = (): Account => acct({ id: "claude:alice", label: "alice@example.com", plan: "max 20x", windows: [{ name: "5h", usedPct: 31, resetsAt: NOW + 2 * H }, week(86, ALICE_RESET)] });

/** alice (this host, hub) over pace at 3.3%/h; bob on pace; carol empty; Codex under; agy and an opencode provider;
 * one host not read. `here` overrides the host the view runs on. */
export function fleet(here = "hub", aliceRate = 3.3): UsageModel {
  let m = buildModel([
    probe("hub", [
      alice(),
      acct({ id: "codex:pro", tool: "codex", label: "dev@example.com", plan: "pro", windows: [{ name: "5h", usedPct: 0 }, week(15, "2026-12-26T22:01:00Z")] }),
      acct({ id: "agy:ultra", tool: "agy", label: "dev@example.com", windows: [{ name: "Claude models", usedPct: 0, resetsAt: NOW + 5 * H }] }),
      acct({ id: "opencode:zai", tool: "opencode", label: "zai-coding", where: "opencode", windows: [{ name: "5h", usedPct: 12, resetsAt: NOW + 3 * H }] }),
    ]),
    probe("box1", [alice()]),
    probe("tablet", [acct({ id: "claude:bob", label: "bob@example.com", plan: "max 20x", windows: [week(96, BOB_RESET)] })]),
    probe("tablet win", [acct({ id: "claude:carol", label: "carol@example.com", plan: "max 20x", where: "win", windows: [week(100, "2026-12-25T12:00:00Z")] })]),
    { host: "box4", error: "unreachable: Connection closed" },
  ], NOW, here);
  m = withBurn(m, [
    { at: NOW - 4 * H, id: "claude:alice", window: "week", usedPct: 86 - aliceRate * 4, resetsAt: Date.parse(ALICE_RESET) },
    { at: NOW, id: "claude:alice", window: "week", usedPct: 86, resetsAt: Date.parse(ALICE_RESET) },
    { at: NOW - 4 * H, id: "claude:bob", window: "week", usedPct: 96, resetsAt: Date.parse(BOB_RESET) },
    { at: NOW, id: "claude:bob", window: "week", usedPct: 96, resetsAt: Date.parse(BOB_RESET) },
  ], NOW);
  return m;
}
