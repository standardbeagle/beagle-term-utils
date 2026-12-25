// The accounts named in config claudeAccounts, in every state one can be in, on every surface: always there, its last
// reading never lost and never taken for one of now.
import assert from "node:assert/strict";
import { test } from "node:test";
import { usageAlerts } from "./alerts.ts";
import type { Sample } from "./burn.ts";
import { buildModel, type HostProbe, type UsageModel, withBurn } from "./model.ts";
import { recordNames } from "./names.ts";
import { claudeTogether, paceReport, paceText } from "./pace.ts";
import { renderPanel } from "./panel.ts";
import type { Account } from "./probe.ts";
import { pinSummary, renderText, statusDetail, subText } from "./render.ts";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_LINES, prune, samplesOf } from "./samples.ts";
import { MAX_LONG, statusRich } from "./status-rich.ts";
import { NARROW, NORMAL, WIDE } from "../lib/status.ts";
import { statusText } from "./status-line.ts";
import { MAX_TITLE, statusTooltip } from "./tooltip.ts";
import { acct, H, NOW, probe, week } from "./fixture.test-util.ts";

const DAY = 24 * H;
const id = (n: number): string => `claude:${String(n)}0000000-0000-4000-8000-000000000000`;
const [ALICE, BOB, CAROL] = [id(1), id(2), id(3)];
const EXPIRED = "access token expired 2026-12-21T09:00Z; no new reading until Claude Code next refreshes it";
const DECLARED = ["alice@", "bob@", "carol@", "dave@"];
const names = new Map([[ALICE, "alice@example.com"], [BOB, "bob@example.com"], [CAROL, "carol@example.com"]]);
const reading = (who: string, usedPct: number, ago: number, resetsIn: number): Sample =>
  ({ at: NOW - ago, id: who, window: "week", usedPct, resetsAt: NOW + resetsIn });
const RECORD = [reading(ALICE, 97, 6 * H, 38 * H), reading(BOB, 96, 7 * H, 5 * DAY), reading(CAROL, 95, H, 2 * DAY)];
const live = (): Account => acct({ id: CAROL, label: "carol@example.com", windows: [week(95, "2026-12-23T16:00:00Z")] });
const expired = (who: string, label: string): Account => acct({ id: who, label, where: "win", error: EXPIRED });

/** alice and bob: signed in, their tokens expired; carol: read now; dave: never seen. */
function view(hosts: HostProbe[] = [probe("hub", [live()]), probe("box1 win", [expired(ALICE, "alice@example.com"), expired(BOB, "bob@example.com")])],
  now = NOW, samples: readonly Sample[] = RECORD): UsageModel {
  return withBurn(buildModel(hosts, now, "hub"), samples, now, { known: names, declared: DECLARED });
}
const plain = (html: string): string => html.replaceAll(/<\/?time[^>]*>/g, "");
function surfaces(m: UsageModel, now = NOW): Record<string, string> {
  return {
    text: renderText(m, now),
    panel: plain(renderPanel(m, now).value),
    wide: statusText(m, now, WIDE),
    tooltip: statusTooltip(m, now),
    rich: JSON.stringify(statusRich(m, now, WIDE)),
    pace: JSON.stringify(paceReport(m, now)),
  };
}

test("every declared account is on every surface, whatever became of its sign-ins", () => {
  const states: Record<string, UsageModel> = {
    "expired and never seen": view(),
    "signed out everywhere": view([probe("hub", [])]),
    "host unreachable": view([{ host: "hub", error: "unreachable" }]),
    "nothing ever read": view([probe("hub", [])], NOW, []),
  };
  for (const [state, m] of Object.entries(states)) {
    for (const [surface, text] of Object.entries(surfaces(m))) {
      for (const who of ["alice", "bob", "carol", "dave"]) assert.match(text, new RegExp(who), `${who}, ${state}, ${surface}`);
    }
    assert.ok(statusTooltip(m, NOW).length <= MAX_TITLE, state);
  }
});

test("an expired token shows the last reading, its age, its reset and why, never a bare unknown", () => {
  const m = view();
  assert.match(renderText(m, NOW), /alice@example\.com — box1.*\n +97% used, last read Mon 10:00 \(~6h ago\), sign-in lapsed · resets Wed 06:00 \(in ~\d+[hd]\)\n +! the sign-in there lapsed Mon 09:00; it is read again once Claude Code is used with this account, or signed in again/);
  assert.match(plain(renderPanel(m, NOW).value), /97% used, last read Mon 10:00 \(~6h ago\), sign-in lapsed/);
  assert.match(statusText(m, NOW, WIDE), /alice 97% used ~6h ago/);
  assert.match(pinSummary(m, NOW), /alice 97% used ~6h ago/);
  assert.match(statusDetail(m, NOW).join("\n"), /alice@example\.com: 97% used/);
  assert.match(statusTooltip(m, NOW), /alice · 97% used/);
  assert.equal(subText(m), "1 accounts on 2 hosts · 1 not signed in · 2 accounts not read");
  assert.match(renderText(m, NOW), /dave@ — not signed in\n +never read, not signed in/);
});

test("signed out, and a host that cannot be reached, each say so with the last reading", () => {
  assert.match(renderText(view([probe("hub", [])]), NOW), /97% used, last read Mon 10:00 \(~6h ago\), not signed in/);
  const m = view([{ host: "hub", error: "unreachable" }]);
  assert.match(renderText(m, NOW), /97% used, last read Mon 10:00 \(~6h ago\), not found on the hosts read/);
  for (const w of [NARROW, NORMAL]) assert.match(statusText(m, NOW, w), /(alice|bob|carol|dave)/, "an account, not only 'hosts not read'");
});

test("a read that answers without a number, or fails, keeps the last one", () => {
  const m = view([probe("hub", [acct({ id: ALICE, label: "alice@example.com" }), acct({ id: BOB, label: "bob@example.com", error: "HTTP 429" })])]);
  const text = renderText(m, NOW);
  assert.match(text, /97% used, last read .*, no usage reported now/);
  assert.match(text, /96% used, last read .*, usage lookups rate-limited/);
});

test("past its reset the old number is said as old, and counts for nothing", () => {
  const now = NOW + 3 * DAY;
  const m = view([probe("hub", [acct({ id: CAROL, label: "carol@example.com", windows: [week(10, "2026-12-30T16:00:00Z")] })]), probe("box1", [expired(ALICE, "alice@example.com")])], now);
  assert.match(renderText(m, now), /97% used, last read .*, sign-in lapsed · should have reset Wed 06:00; not read since/);
  assert.match(statusText(m, now, WIDE), /alice 97% used before its reset/);
  const t = claudeTogether(m, now);
  assert.deepEqual([t?.count, t?.old, t?.resetSince], [3, 1, 1]);
  assert.equal(t?.usedPct, (10 + 96) / 2, "alice is left out: what it has used since is not known");
  assert.match(renderText(m, now), /1 by its last reading; 1 not read since its reset, not counted/);
  assert.match(statusTooltip(m, now).replaceAll("\n", " "), /1 not read since its reset, taken as unused\)/, "the forecast plays it as unused");
});

test("an old reading is never picked, paced, recorded or alerted about; one used up is never next", () => {
  const m = view();
  const report = paceReport(m, NOW);
  assert.deepEqual(report.accounts.filter((a) => a.pace !== undefined).map((a) => a.id), [CAROL]);
  assert.notEqual(report.pick, ALICE);
  assert.notEqual(report.pick, BOB);
  assert.equal(m.claude?.next, undefined, "97 and 96 % used: nothing worth switching to");
  assert.ok(samplesOf(m).every((s) => s.id === CAROL));
  const alerts = usageAlerts(m, NOW, 10);
  assert.doesNotMatch(JSON.stringify(alerts.active), /alice|bob/);
  assert.equal(alerts.unsure(`low:${ALICE}`), true, "its alert stands until it is read again");
  assert.equal(alerts.unsure(`pace:${ALICE}`), true);
});

test("the next account says so when only an earlier reading speaks for it", () => {
  const samples = [reading(ALICE, 20, 6 * H, 38 * H), reading(CAROL, 90, 4 * H, 2 * DAY), reading(CAROL, 95, 0, 2 * DAY)];
  const m = view([probe("hub", [live()]), probe("box1", [expired(ALICE, "alice@example.com")])], NOW, samples);
  assert.deepEqual(m.claude?.next, ALICE);
  assert.match(renderText(m, NOW) + JSON.stringify(paceReport(m, NOW)), /alice \(last read ~6h ago\)/);
});

test("the same view again: nothing of the first is taken for a reading", () => {
  const m = view();
  const again = withBurn(JSON.parse(JSON.stringify(m)) as UsageModel, RECORD, NOW, { known: names, declared: DECLARED });
  assert.deepEqual(again, m);
  const none = withBurn(m, [], NOW);
  assert.deepEqual(none.accounts.map((a) => a.label).sort(), ["alice@example.com", "bob@example.com", "carol@example.com"]);
  assert.ok(none.accounts.every((a) => a.declared === undefined && (a.id === CAROL || a.windows.length === 0)));
});

test("a start of a name with @ matches no longer one", () => {
  const m = withBurn(buildModel([probe("hub", [acct({ id: ALICE, label: "ali@example.com" }), acct({ id: BOB, label: "alibi@example.com" })])], NOW), [], NOW, { declared: ["Ali@"] });
  assert.deepEqual(m.accounts.map((a) => [a.label, a.declared]).sort(), [["ali@example.com", true], ["alibi@example.com", undefined]]);
});

test("many accounts: the declared ones stay in the tooltip, the rich item and its long text", () => {
  const others = Array.from({ length: 8 }, (_, i) => acct({ id: id(i + 10).slice(0, 43), label: `other${String(i)}@example.com`, windows: [week(99, "2026-12-24T16:00:00Z")] }));
  const m = view([probe("hub", [live(), ...others]), probe("box1 win", [expired(ALICE, "alice@example.com"), expired(BOB, "bob@example.com")])]);
  const rich = statusRich(m, NOW, WIDE);
  for (const text of [statusTooltip(m, NOW), JSON.stringify(rich.segments), JSON.stringify(rich.tooltip), rich.long ?? ""]) {
    for (const who of ["alice", "bob", "carol", "dave"]) assert.match(text, new RegExp(who));
  }
  assert.ok(statusTooltip(m, NOW).length <= MAX_TITLE);
  assert.ok((rich.long ?? "").length <= MAX_LONG);
});

test("the record's cap never takes an account's last reading", () => {
  const old = reading(ALICE, 97, 20 * DAY, -10 * DAY);
  const many = Array.from({ length: MAX_LINES + 5 }, (_, i): Sample => ({ at: NOW - H + i, id: `x${String(i % 3)}`, window: "week", usedPct: 1 }));
  const kept = prune([old, ...many], NOW);
  assert.ok(kept.includes(old));
  assert.equal(kept.length, MAX_LINES);
});

test("the tooltip fits however many are declared, and still ends with when it was read", () => {
  for (const n of [1, 4, 6, 8, 14]) {
    for (const gone of new Set([0, n >> 1, n - 1, n])) {
      for (const unread of [0, 3, 40]) {
        const label = (i: number): string => `a-rather-long-name${String(i)}@example.com`;
        const ids = Array.from({ length: n }, (_, i) => id(i + 10).slice(0, 43));
        const accounts = ids.map((a, i) => (i < gone ? expired(a, label(i)) : acct({ id: a, label: label(i), windows: [week(90, "2026-12-24T16:00:00Z")] })));
        const hosts: HostProbe[] = [probe("hub", accounts), ...Array.from({ length: unread }, (_, i) => ({ host: `machine-${String(i)}`, error: "unreachable" }))];
        const m = withBurn(buildModel(hosts, NOW, "hub"), ids.map((a) => reading(a, 90, H, DAY)), NOW, { declared: ids.map((_, i) => label(i)) });
        const text = statusTooltip(m, NOW);
        const what = `${String(n)} declared, ${String(gone)} expired, ${String(unread)} hosts not read: ${text}`;
        assert.ok(text.length <= MAX_TITLE, what);
        assert.match(text, /as of /, what);
        if (unread > 0) assert.match(text.replaceAll("\n", " "), /not read/, what);
      }
    }
  }
});

test("a sign-in without an address keeps the stored name, on file and on screen", () => {
  const dir = mkdtempSync(join(tmpdir(), "names-"));
  try {
    const file = join(dir, "names.json");
    writeFileSync(file, JSON.stringify({ [ALICE]: "alice@example.com" }));
    const m = buildModel([probe("hub", [expired(ALICE, "10000000")])], NOW, "hub");
    const known = recordNames(m, DECLARED, file);
    assert.equal(known.get(ALICE), "alice@example.com");
    assert.match(readFileSync(file, "utf8"), /alice@example\.com/);
    const text = renderText(withBurn(m, RECORD, NOW, { known, declared: ["alice@"] }), NOW);
    assert.match(text, /alice@example\.com — .*\n +97% used/);
    assert.doesNotMatch(text, /10000000|never read/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("without any live Claude reading nothing is said about room, and another tool's number comes before 'never read'", () => {
  const m = view([probe("hub", [])]);
  assert.match(paceText(paceReport(m, NOW), (x) => x), /^not known: no Claude account has a live reading/);
  assert.match(plain(renderPanel(m, NOW).value), /No Claude account has a live reading/);
  const agy = acct({ tool: "agy", id: "agy:erin@example.com", label: "erin@example.com", windows: [{ name: "Pool A", usedPct: 40, resetsAt: Date.parse("2026-12-24T16:00:00Z") }] });
  const other = view([probe("hub", [agy])], NOW, []);
  for (const w of [NARROW, NORMAL]) assert.match(statusText(other, NOW, w), /40%/);
});
