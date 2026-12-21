import assert from "node:assert/strict";
import { test } from "node:test";
import { activityIndex, buildModel, isWork, mergeRuns, shapeText } from "./model.ts";
import { brief, renderBody, renderText } from "./render.ts";

const NOW = 1_797_570_000_000;
const MIN = 60_000;

// Shapes as `beaglectl fleet top --json` gave them on 2026-12-18, cut to the fields the view reads.
const origin = (processId: string, name: string) => ({
  method: "label", host: "hub-laptop", processId, agent: "claude", project: "agnt", name,
});
const run = (over: Record<string, unknown>, labels: Record<string, string>) => ({
  machine: "box2", queue: "default", kind: "test", hold: false, source: "tman", repo: "agnt",
  origin: origin("p1", "go on (Branch)"),
  labels: { agent: "x", kind: "test", repo: "agnt", session: "674120f2-bfb3", ...labels },
  ...over,
});

const TOP = {
  machines: [
    { name: "box2", state: "ok" },
    { name: "runner3", state: "ok" },
    { name: "winbox", state: "unreachable" },
    { name: "box1", state: "ok" },
  ],
  allocations: [
    // a run's booking and the program tman saw inside it: one task
    run({ id: "b1", state: "running", cores: 4, memMb: 4928, peakCores: 5.9, peakMemMb: 1748, currentCores: 0.2,
      queuedAt: NOW - 30 * MIN, admittedAt: NOW - 29 * MIN },
      { agent: "build-unit", frun: "f1", "size.shape": "go_vet_./..." }),
    { ...run({ id: "b1-inner", state: "running", peakCores: 3.6, peakMemMb: 1149, currentCores: 1.4 },
      { agent: "build-unit", frun: "f1" }), queue: undefined },
    run({ id: "w2", state: "waiting", position: 2, cores: 4, memMb: 6144, queuedAt: NOW - 20 * MIN },
      { agent: "sa-unit", frun: "f2" }),
    run({ id: "w1", state: "waiting", position: 1, cores: 4, memMb: 6144, queuedAt: NOW - 25 * MIN, attention: "stalled" },
      { agent: "lint-t1", frun: "f3" }),
    // another agent's build
    run({ id: "b2", machine: "runner3", kind: "build", state: "running", cores: 3, memMb: 3840,
      admittedAt: NOW - 2 * MIN, queuedAt: NOW - 2 * MIN, origin: origin("p2", "perf a/b"), repo: "beagle-term" },
      { agent: "bt-perf-ab", frun: "f4", kind: "build" }),
    // a CI job's hold
    { id: "c1", machine: "box1", queue: "default", kind: "ci", state: "held", name: "hold", repo: "standardbeagle/beagle-term",
      admittedAt: NOW - 10 * MIN, cores: 3, memMb: 5888, origin: { method: "unknown" },
      labels: { agent: "ci:win-box1:x", job: "smoke", kind: "ci", run: "5022", runner: "win-box1", repo: "standardbeagle/beagle-term" } },
    // standing holds: an agent's and a container's, not work
    { id: "h1", machine: "box2", kind: "agent", state: "held", labels: { agent: "agent:claude:1", kind: "agent" } },
    { id: "h2", machine: "runner3", kind: "other", state: "held", labels: { agent: "container:x", kind: "container" } },
  ],
};

test("standing holds are not work; runs, CI and leases are", () => {
  assert.equal(isWork({ kind: "agent" }), false);
  assert.equal(isWork({ kind: "other", labels: { kind: "container" } }), false);
  assert.equal(isWork({ kind: "other", labels: { frun: "f9" } }), true);
  assert.equal(isWork({ kind: "ci" }), true);
  assert.equal(isWork({ kind: "e2e", source: "lease" }), true);
});

test("a run's booking and its inner program are one task with the larger figures", () => {
  const tasks = mergeRuns([TOP.allocations[0], TOP.allocations[1]] as Record<string, unknown>[]);
  assert.equal(tasks.length, 1);
  const [t] = tasks;
  assert.ok(t);
  assert.equal(t.id, "b1");
  assert.equal(t.queue, "default");
  assert.equal(t.cores, 4);
  assert.equal(t.cpuNow, 1.4);
  assert.equal(t.peakCores, 5.9);
  assert.equal(t.detail, "go vet ./...");
});

test("work is grouped by the agent that asked for it, busiest first, CI last", () => {
  const m = buildModel(TOP, new Map(), NOW);
  assert.deepEqual(m.owners.map((o) => o.label), ["go on (Branch)", "perf a/b", "CI · beagle-term run 5022"]);
  const [first] = m.owners;
  assert.deepEqual(first?.tasks.map((t) => [t.name, t.state]), [
    ["build-unit", "running"],
    ["lint-t1", "stalled"],
    ["sa-unit", "waiting"],
  ]);
  assert.deepEqual(m.counts, { running: 2, stalled: 1, waiting: 1, held: 1 });
  assert.deepEqual(m.oldestWait, { task: "lint-t1", owner: "go on (Branch)", since: NOW - 25 * MIN });
});

test("machines listed are the busy ones and the unhealthy ones", () => {
  const m = buildModel(TOP, new Map(), NOW);
  assert.deepEqual(m.machines, [
    { name: "box2", state: "ok", running: 1, waiting: 2 },
    { name: "runner3", state: "ok", running: 1, waiting: 0 },
    { name: "winbox", state: "unreachable", running: 0, waiting: 0 },
  ]);
});

test("BeagleTerm's terminal name and state replace the origin's when the process is known", () => {
  const act = activityIndex({ processes: [{ processId: "p2", name: "perf work", state: "waiting" }, { name: "no id" }] });
  const m = buildModel(TOP, act, NOW);
  const perf = m.owners.find((o) => o.key === "proc:p2");
  assert.ok(perf);
  assert.equal(perf.label, "perf work");
  assert.equal(perf.activity, "waiting");
});

test("no top table is an error in the model, not an exception", () => {
  const m = buildModel("nope", new Map(), NOW);
  assert.match(m.error ?? "", /no allocation table/);
  assert.equal(m.owners.length, 0);
});

test("the renderings name every task and escape what agents wrote", () => {
  const hostile = {
    ...TOP,
    allocations: TOP.allocations.map((a, i) => (i === 4 ? { ...a, origin: origin("p2", "<img src=x onerror=alert(1)>") } : a)),
  };
  const m = buildModel(hostile, new Map(), NOW);
  const text = renderText(m, NOW);
  for (const name of ["build-unit", "lint-t1", "sa-unit", "bt-perf-ab", "smoke"]) assert.ok(text.includes(name), name);
  assert.match(text, /box2 #1/);
  assert.match(text, /oldest wait 25m \(lint-t1\)/);
  const page = renderBody(m, NOW).value;
  assert.ok(!page.includes("<img"), "owner names are escaped");
  assert.ok(page.includes("&#60;img"));
  // times the page keeps current itself: the epoch it counts from, and the words as of now
  assert.ok(page.includes(`data-ago="${String(NOW - 25 * MIN)}" data-pre="waited ">waited 25m<`));
  assert.equal(brief(m), "2 running · 1 waiting · 1 stalled");
  // the panel filters itself: rows carry their state and machine, sections their tool, the bar the choices
  assert.match(page, /<tr data-row data-f-state="stalled" data-f-machine="box2">/);
  assert.match(page, /<section data-key="proc:p1" data-f-tool="claude"><h2 data-collapse>/);
  assert.match(page, /data-filter="state" data-value="stalled"/);
  assert.match(page, /<select data-filter="machine"><option value="">every machine<\/option><option value="box1">box1<\/option><option value="box2">/);
});

test("a lease is named by what it leases, its holder's title stays the owner", () => {
  const lease = {
    id: "lease-1", machine: "box1-win", kind: "e2e", state: "held", source: "lease", agentLabel: "a long terminal title",
    owner: { host: "hub", processId: "p9", name: "a long terminal title" }, reason: "idle-CPU measurement",
    labels: { target: "box1-win", resourceKind: "win-e2e" }, admittedAt: NOW - 60 * MIN,
  };
  const m = buildModel({ machines: [], allocations: [lease] }, new Map(), NOW);
  const [owner] = m.owners;
  assert.ok(owner);
  assert.equal(owner.label, "a long terminal title");
  const [task] = owner.tasks;
  assert.ok(task);
  assert.equal(task.name, "win-e2e lease");
  assert.equal(task.detail, "idle-CPU measurement");
});

test("shape text reads as the command", () => {
  assert.equal(shapeText("bash_.brief/mut-all.sh"), "bash .brief/mut-all.sh");
  assert.equal(shapeText(undefined), undefined);
});

test("a task stalled past the threshold raises one alert; a failed read keeps what is up", async () => {
  const { stallAlerts } = await import("./alerts.ts");
  const stalled = { ...TOP, allocations: TOP.allocations.map((x) => ("id" in x && x.id === "w1" ? { ...x, attentionSince: NOW - 12 * MIN } : x)) };
  const m = buildModel(stalled, new Map(), NOW);
  const r = stallAlerts(m, NOW, 10);
  const [first, ...more] = r.active;
  assert.ok(first);
  assert.equal(more.length, 0);
  assert.equal(first.key, "stalled:w1@box2");
  assert.match(first.title, /^Stalled 12m: lint-t1 on box2$/);
  assert.equal(stallAlerts(m, NOW, 15).active.length, 0, "not yet at 15 minutes");
  assert.equal(r.unsure("stalled:w1@box2"), false);
  assert.equal(stallAlerts({ ...m, error: "fleet top: timed out" }, NOW, 10).unsure("anything"), true);
});

test("cancel ends a run's program before its booking, only what fleet top marks cancellable, only tasks shown", async () => {
  const { findTask } = await import("./act.ts");
  const withActions = {
    ...TOP,
    allocations: TOP.allocations.map((x) => ("id" in x && (x.id === "b1" || x.id === "b1-inner") ? { ...x, actions: ["cancel"], tmanId: x.id } : x)),
  };
  const m = buildModel(withActions, new Map(), NOW);
  const t = findTask(m, "b1", "box2");
  assert.ok(t);
  assert.deepEqual(t.cancel.map((c) => c.id), ["b1-inner", "b1"]);
  assert.equal(t.cancel[0]?.tmanId, "b1-inner");
  assert.deepEqual(findTask(m, "w2", "box2")?.cancel, [], "no cancel action, no button");
  assert.equal(findTask(m, "b1", "runner3"), undefined, "the machine must match too");
  assert.equal(findTask(m, "nope", "box2"), undefined);
  const page = renderBody(m, NOW).value;
  assert.match(page, /data-action="cancel" data-args="\{&#34;id&#34;:&#34;b1&#34;,&#34;machine&#34;:&#34;box2&#34;\}" data-confirm="Cancel build-unit on box2\?/);
  assert.equal((page.match(/data-action="cancel"/g) ?? []).length, 1);
  assert.match(page, /data-action="terminal" data-args="\{&#34;processId&#34;:&#34;p1&#34;\}"/);
});
