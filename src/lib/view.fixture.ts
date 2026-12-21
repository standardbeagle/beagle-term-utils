// For tests: a minimal view run end to end (open.test.ts). Its collection waits until the file FIXTURE_GATE exists,
// so a test can see what the view shows before its first collection lands. Not a view anyone installs.

import { existsSync } from "node:fs";
import { html } from "./html.ts";
import { isRecord } from "./json.ts";
import { runView } from "./view.ts";

interface Demo {
  readonly n: number;
  readonly at: number;
}

const gate = process.env["FIXTURE_GATE"] ?? "";

async function collect(): Promise<Demo> {
  while (gate !== "" && !existsSync(gate)) await new Promise((r) => setTimeout(r, 50));
  return { n: 2, at: Date.now() };
}

process.exitCode = await runView<Demo>(
  {
    name: "demo",
    title: "Demo",
    defaultIntervalS: 300,
    usage: "demo",
    collect,
    text: (m) => `demo n=${String(m.n)}`,
    body: (m) => html`<p>n=${String(m.n)}</p>`,
    sub: (m) => `n=${String(m.n)}`,
    brief: (m) => `n=${String(m.n)}`,
    pin: (m) => `n ${String(m.n)}`,
    // FIXTURE_ALERT=1: always one alert up, to see who raises it.
    ...(process.env["FIXTURE_ALERT"] === "1"
      ? {
        alerts: {
          defaultThreshold: 10,
          read: () => ({
            active: [{ key: "k", sig: "k", title: "up", summary: "", severity: "warning" as const }],
            unsure: () => false,
            followUp: () => undefined,
          }),
        },
      }
      : {}),
    latest: {
      parse: (v) => (isRecord(v) && typeof v["n"] === "number" && typeof v["at"] === "number" ? { n: v["n"], at: v["at"] } : undefined),
    },
  },
  process.argv.slice(2),
);
