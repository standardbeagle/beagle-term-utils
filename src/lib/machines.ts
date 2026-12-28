// The machines list: `<label> <ssh target> [kind]` per row, # comments. A `nowsl` row is a Windows machine whose WSL, the
// target it names, is switched off for good: nothing answers there, so it is not a machine to ask. Where it is: $FLEET_VIEWS_MACHINES, else the
// config's "machines" (config.ts), else machines.txt beside the config file.

import { readFileSync } from "node:fs";
import { readConfig } from "./config.ts";

export function machinesFile(env: NodeJS.ProcessEnv = process.env): string {
  const given = env["FLEET_VIEWS_MACHINES"] ?? "";
  return given !== "" ? given : readConfig(env).machines;
}

export interface MachineRow {
  readonly label: string;
  readonly target: string;
}

export function parseMachines(text: string): MachineRow[] {
  const out: MachineRow[] = [];
  for (const line of text.split("\n")) {
    const [label, target, kind] = line.trim().split(/\s+/);
    if (label === undefined || label === "" || label.startsWith("#") || target === undefined || target.startsWith("#")) continue;
    if (kind === "nowsl") continue;
    out.push({ label, target });
  }
  return out;
}

/** The rows, or none when there is no machines list (this host alone). */
export function readMachines(): MachineRow[] {
  try {
    return parseMachines(readFileSync(machinesFile(), "utf8"));
  } catch {
    return [];
  }
}

/** How to ssh to a machine fleet top names: its machines-list target, else the name itself. */
export function sshTarget(machine: string, rows: readonly MachineRow[] = readMachines()): string {
  return rows.find((r) => r.label === machine)?.target ?? machine;
}
