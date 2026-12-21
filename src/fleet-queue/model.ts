// The fleet as a queue of work, grouped by who asked for it. `beaglectl fleet top` arranges the same allocations by
// machine and queue (where capacity goes); this arranges them by agent and task (what each agent is waiting on).
//
// Work is every allocation that is not an agent's or a container's standing hold: builds, tests, lints, e2e leases
// and CI jobs. a fleet runner (fleet-run) books one allocation for a run and tman tracks the program inside it as a second one with the
// same `frun` label; the two are one task here, with the booking's queue and size and the largest CPU figures.

import { arr, isRecord, num, rec, records, str, type JsonRecord } from "../lib/json.ts";

export type TaskState = "running" | "stalled" | "waiting" | "held";

export interface Task {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly state: TaskState;
  readonly machine: string;
  readonly queue?: string;
  /** Place in the machine's queue, 1 = next. */
  readonly position?: number;
  readonly repo?: string;
  /** What runs: the size shape fleet-run recorded, a CI job, or a lease's reason. */
  readonly detail?: string;
  readonly queuedAt?: number;
  /** When BeagleTerm marked it stalled. */
  readonly stalledSince?: number;
  readonly startedAt?: number;
  readonly cores?: number;
  readonly memMb?: number;
  readonly cpuNow?: number;
  readonly peakCores?: number;
  readonly peakMemMb?: number;
  /** The allocations a cancel ends (fleet top marks them cancellable): a run's program first, then its booking. */
  readonly cancel: readonly CancelTarget[];
}

export interface CancelTarget {
  readonly id: string;
  readonly machine: string;
  /** tman's run id, for `tman kill` on the machine. */
  readonly tmanId?: string;
}

export type OwnerKind = "agent" | "ci" | "other";

export interface Owner {
  readonly key: string;
  readonly label: string;
  readonly kind: OwnerKind;
  readonly tool?: string;
  readonly project?: string;
  readonly host?: string;
  /** What BeagleTerm says the owner's terminal is doing (working, waiting on you, idle), when it knows. */
  readonly activity?: string;
  /** The owner's BeagleTerm terminal, for "go to its terminal". */
  readonly processId?: string;
  readonly tasks: readonly Task[];
}

export interface MachineLoad {
  readonly name: string;
  readonly state: string;
  readonly running: number;
  readonly waiting: number;
}

export interface QueueModel {
  readonly at: number;
  readonly error?: string;
  readonly owners: readonly Owner[];
  readonly counts: Readonly<Record<TaskState, number>>;
  readonly oldestWait?: { readonly task: string; readonly owner: string; readonly since: number };
  readonly machines: readonly MachineLoad[];
}

/** processId -> what BeagleTerm's activity list says about that terminal. */
export type ActivityIndex = ReadonlyMap<string, { readonly name?: string; readonly state?: string }>;

const STANDING_HOLDS = new Set(["agent", "other"]);

export function isWork(a: JsonRecord): boolean {
  const kind = str(a, "kind") ?? "other";
  return !STANDING_HOLDS.has(kind) || str(rec(a, "labels"), "frun") !== undefined;
}

function stateOf(a: JsonRecord): TaskState {
  if (str(a, "attention") === "stalled") return "stalled";
  const s = str(a, "state");
  return s === "running" || s === "waiting" ? s : "held";
}

function maxOf(...xs: (number | undefined)[]): number | undefined {
  const ys = xs.filter((x): x is number => x !== undefined);
  return ys.length === 0 ? undefined : Math.max(...ys);
}

function opt<K extends string, V>(key: K, v: V | undefined): Partial<Record<K, V>> {
  return v === undefined ? {} : ({ [key]: v } as Record<K, V>);
}

function shortRepo(repo: string | undefined): string | undefined {
  return repo?.replace(/^[^/]+\//, "");
}

/** fleet-run's size shape ("go_vet_./internal/proxy/", "bash_.brief/mut-all.sh") as the command it stands for. */
export function shapeText(shape: string | undefined): string | undefined {
  return shape?.replace(/_/g, " ");
}

function cancelOf(a: JsonRecord): CancelTarget[] {
  const id = str(a, "id");
  if (id === undefined || !arr(a, "actions").includes("cancel")) return [];
  return [{ id, machine: str(a, "machine") ?? "?", ...opt("tmanId", str(a, "tmanId")) }];
}

function taskOf(a: JsonRecord): Task {
  const labels = rec(a, "labels");
  const kind = str(a, "kind") ?? str(labels, "kind") ?? "other";
  const isCi = kind === "ci";
  const isLease = str(a, "source") === "lease";
  // A lease's agentLabel is its holder's terminal title, which is the owner's name, not the task's.
  const name = isCi
    ? (str(labels, "job") ?? str(a, "agentLabel") ?? "job")
    : isLease
      ? `${str(labels, "resourceKind") ?? "machine"} lease`
      : (str(labels, "agent") ?? str(a, "agentLabel") ?? str(a, "name") ?? str(a, "id") ?? "?");
  const detail = isCi
    ? str(labels, "runner")
    : (shapeText(str(labels, "size.shape")) ?? str(a, "reason"));
  return {
    id: str(a, "id") ?? "?",
    name,
    kind,
    state: stateOf(a),
    machine: str(a, "machine") ?? "?",
    ...opt("queue", str(a, "queue")),
    ...opt("position", num(a, "position")),
    ...opt("repo", shortRepo(str(a, "repo") ?? str(labels, "repo"))),
    ...opt("detail", detail),
    ...opt("queuedAt", num(a, "queuedAt")),
    ...opt("stalledSince", str(a, "attention") === "stalled" ? num(a, "attentionSince") : undefined),
    ...opt("startedAt", num(a, "admittedAt")),
    ...opt("cores", num(a, "cores")),
    ...opt("memMb", num(a, "memMb")),
    ...opt("cpuNow", num(a, "currentCores")),
    ...opt("peakCores", num(a, "peakCores")),
    ...opt("peakMemMb", num(a, "peakMemMb")),
    cancel: cancelOf(a),
  };
}

/** One task per fleet-run run: the booking (it has a queue) carries the figures of the program tman saw inside it. */
export function mergeRuns(allocs: readonly JsonRecord[]): Task[] {
  const byRun = new Map<string, JsonRecord[]>();
  const out: Task[] = [];
  for (const a of allocs) {
    const frun = str(rec(a, "labels"), "frun");
    if (frun === undefined) {
      out.push(taskOf(a));
      continue;
    }
    const key = `${frun}@${str(a, "machine") ?? ""}`;
    byRun.set(key, [...(byRun.get(key) ?? []), a]);
  }
  for (const group of byRun.values()) {
    const booking = group.find((a) => str(a, "queue") !== undefined) ?? group[0];
    if (booking === undefined) continue;
    const t = taskOf(booking);
    const tasks = group.map(taskOf);
    const running = tasks.some((x) => x.state === "running");
    out.push({
      ...t,
      state: t.state === "waiting" && running ? "running" : t.state,
      ...opt("cpuNow", maxOf(...tasks.map((x) => x.cpuNow))),
      ...opt("peakCores", maxOf(...tasks.map((x) => x.peakCores))),
      ...opt("peakMemMb", maxOf(...tasks.map((x) => x.peakMemMb))),
      // The program inside the run first, the booking last, so the booking cannot admit it again.
      cancel: [...group.filter((x) => x !== booking).flatMap(cancelOf), ...cancelOf(booking)],
    });
  }
  return out;
}

interface OwnerHead {
  readonly key: string;
  readonly label: string;
  readonly kind: OwnerKind;
  readonly tool?: string;
  readonly project?: string;
  readonly host?: string;
  readonly processId?: string;
}

function ownerOf(a: JsonRecord): OwnerHead {
  const labels = rec(a, "labels");
  const kind = str(a, "kind");
  if (kind === "ci") {
    const repo = shortRepo(str(labels, "repo") ?? str(a, "repo")) ?? "?";
    const runId = str(labels, "run");
    return {
      key: `ci:${repo}:${runId ?? ""}`,
      label: runId === undefined ? `CI · ${repo}` : `CI · ${repo} run ${runId}`,
      kind: "ci",
      tool: "github",
      project: repo,
    };
  }
  const origin = rec(a, "origin");
  const owner = rec(a, "owner");
  const processId = str(origin, "processId") ?? str(owner, "processId");
  const session = str(labels, "session");
  const label = str(origin, "name") ?? str(owner, "name")
    ?? (session === undefined ? undefined : `session ${session.slice(0, 8)}`)
    ?? str(labels, "agent") ?? "unattributed";
  return {
    key: processId === undefined ? `label:${label}` : `proc:${processId}`,
    label,
    kind: processId === undefined ? "other" : "agent",
    ...opt("tool", str(origin, "agent") ?? str(labels, "agentkind")),
    ...opt("project", str(origin, "project") ?? shortRepo(str(labels, "repo"))),
    ...opt("host", str(origin, "host") ?? str(owner, "host")),
    ...opt("processId", processId),
  };
}

const STATE_ORDER: Record<TaskState, number> = { running: 0, stalled: 1, waiting: 2, held: 3 };

export function compareTasks(a: Task, b: Task): number {
  return STATE_ORDER[a.state] - STATE_ORDER[b.state]
    || a.machine.localeCompare(b.machine)
    || (a.position ?? Infinity) - (b.position ?? Infinity)
    || (a.queuedAt ?? 0) - (b.queuedAt ?? 0)
    || a.name.localeCompare(b.name);
}

function ownerRank(o: Owner): [number, number, number] {
  const n = (s: TaskState): number => o.tasks.filter((t) => t.state === s).length;
  const oldest = Math.min(...o.tasks.filter((t) => t.state === "waiting" || t.state === "stalled").map((t) => t.queuedAt ?? Infinity));
  // Agents before CI; then whoever has the most work waiting, then the longest wait.
  return [o.kind === "ci" ? 1 : 0, -(n("waiting") + n("stalled") + n("running")), oldest];
}

export function buildModel(top: unknown, activity: ActivityIndex, at: number): QueueModel {
  const counts: Record<TaskState, number> = { running: 0, stalled: 0, waiting: 0, held: 0 };
  if (!isRecord(top)) {
    return { at, error: "fleet top returned no allocation table", owners: [], counts, machines: [] };
  }
  const work = records(top, "allocations").filter(isWork);

  // Group by owner first, then merge each owner's runs: the two allocations of one run share an owner.
  const heads = new Map<string, OwnerHead>();
  const allocsByOwner = new Map<string, JsonRecord[]>();
  for (const a of work) {
    const head = ownerOf(a);
    if (!heads.has(head.key)) heads.set(head.key, head);
    allocsByOwner.set(head.key, [...(allocsByOwner.get(head.key) ?? []), a]);
  }

  const owners: Owner[] = [];
  for (const [key, allocs] of allocsByOwner) {
    const head = heads.get(key);
    if (head === undefined) continue;
    const tasks = mergeRuns(allocs).sort(compareTasks);
    const { processId } = head;
    const act = processId === undefined ? undefined : activity.get(processId);
    owners.push({
      ...head,
      label: head.kind === "agent" && act?.name !== undefined ? act.name : head.label,
      ...opt("activity", act?.state),
      tasks,
    });
  }
  owners.sort((a, b) => {
    const [x, y] = [ownerRank(a), ownerRank(b)];
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || a.label.localeCompare(b.label);
  });

  let oldestWait: QueueModel["oldestWait"];
  const machineLoad = new Map<string, { running: number; waiting: number }>();
  for (const o of owners) {
    for (const t of o.tasks) {
      counts[t.state] += 1;
      const m = machineLoad.get(t.machine) ?? { running: 0, waiting: 0 };
      if (t.state === "running") m.running += 1;
      if (t.state === "waiting" || t.state === "stalled") {
        m.waiting += 1;
        if (t.queuedAt !== undefined && (oldestWait === undefined || t.queuedAt < oldestWait.since)) {
          oldestWait = { task: t.name, owner: o.label, since: t.queuedAt };
        }
      }
      machineLoad.set(t.machine, m);
    }
  }

  const machines = records(top, "machines")
    .map((m): MachineLoad => {
      const name = str(m, "name") ?? "?";
      const load = machineLoad.get(name) ?? { running: 0, waiting: 0 };
      return { name, state: str(m, "state") ?? "?", ...load };
    })
    .filter((m) => m.running + m.waiting > 0 || m.state !== "ok");

  return { at, owners, counts, machines, ...opt("oldestWait", oldestWait) };
}

/** BeagleTerm's `activity list --json` as an index by process id. */
export function activityIndex(list: unknown): ActivityIndex {
  const out = new Map<string, { name?: string; state?: string }>();
  if (!isRecord(list)) return out;
  for (const p of records(list, "processes")) {
    const id = str(p, "processId");
    if (id !== undefined) out.set(id, { ...opt("name", str(p, "name")), ...opt("state", str(p, "state")) });
  }
  return out;
}
