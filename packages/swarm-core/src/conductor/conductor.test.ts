import { test, expect } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitRun } from "../git/wrapper.ts";
import { Conductor } from "./index.ts";
import type { FrontierCLI, Subtask, RepoContext, Patch, FrontierEvent, FrontierExecEvent } from "../frontier/index.ts";
import type { WorkerBackend, WorkerTask, WorkerResult } from "../worker/index.ts";
import type { Update } from "../ipc/types.ts";

async function makeRepo(): Promise<string> {
  const repo = mkdtempSync(join(tmpdir(), "cond-"));
  await gitRun(["init", "-b", "main"], { cwd: repo });
  await gitRun(["config", "user.email", "t@t"], { cwd: repo });
  await gitRun(["config", "user.name", "t"], { cwd: repo });
  writeFileSync(join(repo, "README"), "x\n");
  await gitRun(["add", "."], { cwd: repo });
  await gitRun(["commit", "-m", "init"], { cwd: repo });
  return repo;
}

// Stub Frontier: captures extraContext it was called with (for OSS feedback assertions).
// close() pushes "__closed__" so tests can verify it was called.
function stubFrontier(plan: Subtask[], capture?: { extras: string[] }): FrontierCLI {
  return {
    plan: async (_u: string, _c: RepoContext) => ({ subtasks: plan }),
    execute: async (s: Subtask, wp: string, extraContext?: string): Promise<Patch> => {
      if (capture) capture.extras.push(extraContext ?? "");
      const file = join(wp, `frontier-${s.id}.txt`);
      writeFileSync(file, `frontier touched ${s.id}\n`);
      await gitRun(["add", "."], { cwd: wp });
      await gitRun(["commit", "-m", `f-${s.id}`], { cwd: wp });
      const diff = await gitRun(["format-patch", "-1", "--stdout"], { cwd: wp });
      const p = join(wp, `result-${s.id}.patch`);
      writeFileSync(p, diff.stdout);
      return { patchPath: p, filesChanged: [`frontier-${s.id}.txt`], costUsd: 0.05 };
    },
    stream: async function* (): AsyncIterable<FrontierEvent> { yield { type: "turn_end" }; },
    close: async () => { if (capture) capture.extras.push("__closed__"); }
  };
}

// Stub Worker: captures contextBrief it received, produces a real non-empty patch.
function makeStubWorker(captureBriefs?: string[]): WorkerBackend {
  return {
    name: "stub",
    async run(task: WorkerTask, _signal: AbortSignal): Promise<WorkerResult> {
      if (captureBriefs) captureBriefs.push(task.contextBrief ?? "");
      const file = join(task.worktreePath, `${task.subtaskId}.txt`);
      writeFileSync(file, `worked on ${task.subtaskId}\n`);
      await gitRun(["add", "."], { cwd: task.worktreePath });
      const diff = await gitRun(["diff", "--cached", "--no-color"], { cwd: task.worktreePath });
      const p = join(task.worktreePath, "result.patch");
      writeFileSync(p, diff.stdout);
      return {
        workerId: task.id, status: "done", filesChanged: [`${task.subtaskId}.txt`],
        patchPath: p, stdoutTail: "", exitCode: 0, modelUsed: "stub", costUsd: 0.002, durationMs: 10
      };
    }
  };
}

test("Conductor: 2 easy tasks → plan_ready + 2 worker_done + session_done (in order)", async () => {
  const repo = await makeRepo();
  const home = mkdtempSync(join(tmpdir(), "home-"));
  const plan: Subtask[] = [
    { id:"t1", desc:"task one", complexity:"easy", fileSet:["a.ts"], dependsOn:[] },
    { id:"t2", desc:"task two", complexity:"easy", fileSet:["b.ts"], dependsOn:[] }
  ];
  const conductor = new Conductor({ frontier: stubFrontier(plan), workerBackend: makeStubWorker(), repoRoot: repo, swarmHome: home, rebaseIntervalMs: 60_000 });
  const events: Update[] = [];
  for await (const u of conductor.run("rename foo to bar", new AbortController().signal)) events.push(u);
  const types = events.map(e => e.type);
  expect(types[0]).toBe("session_started");
  expect(types).toContain("plan_ready");
  expect(events.filter(e => e.type === "worker_spawn").length).toBe(2);
  expect(events.filter(e => e.type === "worker_done").length).toBe(2);
  expect(types[types.length - 1]).toBe("session_done");
  // Ordering: every worker_spawn precedes its matching worker_done
  const idxSpawn1 = types.indexOf("worker_spawn");
  const idxDone1 = types.indexOf("worker_done");
  expect(idxSpawn1).toBeLessThan(idxDone1);
}, 30_000);

test("Conductor: contextBrief is injected into every worker task", async () => {
  const repo = await makeRepo();
  const home = mkdtempSync(join(tmpdir(), "home-"));
  const plan: Subtask[] = [
    { id:"t1", desc:"first",  complexity:"easy", fileSet:["a"], dependsOn:[] },
    { id:"t2", desc:"second", complexity:"easy", fileSet:["b"], dependsOn:["t1"] }
  ];
  const briefs: string[] = [];
  const conductor = new Conductor({ frontier: stubFrontier(plan), workerBackend: makeStubWorker(briefs), repoRoot: repo, swarmHome: home, rebaseIntervalMs: 60_000 });
  for await (const _ of conductor.run("rename foo to bar everywhere", new AbortController().signal)) {}
  expect(briefs.length).toBe(2);
  expect(briefs[0]).toContain("rename foo to bar");
  expect(briefs[1]).toContain("rename foo to bar");
  // Second brief must show t1 as COMPLETED (apply-before-release ordering).
  expect(briefs[1]).toContain("t1");
  expect(briefs[1]).toContain("COMPLETED");
}, 30_000);

test("Conductor: OSS feedback flows into FrontierCLI.execute as extraContext", async () => {
  const repo = await makeRepo();
  const home = mkdtempSync(join(tmpdir(), "home-"));
  const plan: Subtask[] = [
    { id:"t1", desc:"easy work", complexity:"easy", fileSet:["a"], dependsOn:[] },
    { id:"t2", desc:"hard work", complexity:"hard", fileSet:["b"], dependsOn:["t1"] }
  ];
  const capture = { extras: [] as string[] };
  const conductor = new Conductor({ frontier: stubFrontier(plan, capture), workerBackend: makeStubWorker(), repoRoot: repo, swarmHome: home, rebaseIntervalMs: 60_000 });
  for await (const _ of conductor.run("x", new AbortController().signal)) {}
  const realCalls = capture.extras.filter(e => e !== "__closed__");
  expect(realCalls.length).toBe(1);
  expect(realCalls[0]).toContain("t1");
  expect(capture.extras).toContain("__closed__");
}, 30_000);

test("Conductor: worker producing empty patch is retagged-as-hard and routed to frontier", async () => {
  const repo = await makeRepo();
  const home = mkdtempSync(join(tmpdir(), "home-"));
  const emptyWorker: WorkerBackend = {
    name: "empty",
    async run(task: WorkerTask, _s: AbortSignal): Promise<WorkerResult> {
      const p = join(task.worktreePath, "result.patch");
      writeFileSync(p, "");
      return { workerId: task.id, status: "done", filesChanged: [], patchPath: p, stdoutTail: "", exitCode: 0, modelUsed: "empty", costUsd: 0, durationMs: 1 };
    }
  };
  const plan: Subtask[] = [{ id:"t1", desc:"do nothing", complexity:"easy", fileSet:["a"], dependsOn:[] }];
  const capture = { extras: [] as string[] };
  const conductor = new Conductor({ frontier: stubFrontier(plan, capture), workerBackend: emptyWorker, repoRoot: repo, swarmHome: home, rebaseIntervalMs: 60_000 });
  const events: Update[] = [];
  for await (const u of conductor.run("x", new AbortController().signal)) events.push(u);
  expect(events.some(e => e.type === "worker_failed")).toBe(true);
  expect(events.some(e => e.type === "frontier_done")).toBe(true);
}, 30_000);

test("Conductor: abort mid-session still emits session_done and calls frontier.close", async () => {
  const repo = await makeRepo();
  const home = mkdtempSync(join(tmpdir(), "home-"));
  const slowWorker: WorkerBackend = {
    name: "slow",
    async run(task: WorkerTask, signal: AbortSignal): Promise<WorkerResult> {
      await new Promise<void>((res, rej) => {
        const t = setTimeout(res, 10_000);
        signal.addEventListener("abort", () => { clearTimeout(t); rej(new Error("aborted")); }, { once: true });
      });
      const p = join(task.worktreePath, "result.patch");
      writeFileSync(p, "x");
      return { workerId: task.id, status: "done", filesChanged: [], patchPath: p, stdoutTail: "", exitCode: 0, modelUsed: "slow", costUsd: 0, durationMs: 0 };
    }
  };
  const plan: Subtask[] = [{ id:"t1", desc:"slow task", complexity:"easy", fileSet:["a"], dependsOn:[] }];
  const capture = { extras: [] as string[] };
  const conductor = new Conductor({ frontier: stubFrontier(plan, capture), workerBackend: slowWorker, repoRoot: repo, swarmHome: home, rebaseIntervalMs: 60_000 });
  const ac = new AbortController();
  const events: Update[] = [];
  const iter = conductor.run("x", ac.signal);
  setTimeout(() => ac.abort(), 150);
  for await (const u of iter) events.push(u);
  expect(events[0].type).toBe("session_started");
  expect(events[events.length - 1].type).toBe("session_done");
  expect(capture.extras).toContain("__closed__");
}, 15_000);

test("Conductor: depends_on causes sequential dispatch (t1 strictly before t2)", async () => {
  const repo = await makeRepo();
  const home = mkdtempSync(join(tmpdir(), "home-"));
  const order: string[] = [];
  const trackingWorker: WorkerBackend = {
    name: "tracking",
    async run(task: WorkerTask, _signal: AbortSignal): Promise<WorkerResult> {
      order.push(task.subtaskId);
      const file = join(task.worktreePath, `${task.subtaskId}.txt`);
      writeFileSync(file, `${task.subtaskId}\n`);
      await gitRun(["add", "."], { cwd: task.worktreePath });
      const diff = await gitRun(["diff", "--cached", "--no-color"], { cwd: task.worktreePath });
      const p = join(task.worktreePath, "result.patch");
      writeFileSync(p, diff.stdout);
      return { workerId: task.id, status: "done", filesChanged: [`${task.subtaskId}.txt`], patchPath: p, stdoutTail: "", exitCode: 0, modelUsed: "t", costUsd: 0, durationMs: 5 };
    }
  };
  const plan: Subtask[] = [
    { id:"t2", desc:"b", complexity:"easy", fileSet:["b"], dependsOn:["t1"] },
    { id:"t1", desc:"a", complexity:"easy", fileSet:["a"], dependsOn:[] }
  ];
  const conductor = new Conductor({ frontier: stubFrontier(plan), workerBackend: trackingWorker, repoRoot: repo, swarmHome: home, rebaseIntervalMs: 60_000 });
  for await (const _ of conductor.run("x", new AbortController().signal)) {}
  expect(order).toEqual(["t1", "t2"]);
}, 30_000);

test("Conductor: worker_model_locked is emitted when backend invokes onEvent callback", async () => {
  const repo = await makeRepo();
  const home = mkdtempSync(join(tmpdir(), "home-"));
  const lockingWorker: WorkerBackend = {
    name: "locking",
    async run(task: WorkerTask, _s: AbortSignal, onEvent): Promise<WorkerResult> {
      if (onEvent) onEvent({ type: "model_locked", model: "kimi-k2.5" });
      const file = join(task.worktreePath, `${task.subtaskId}.txt`);
      writeFileSync(file, `worked\n`);
      await gitRun(["add", "."], { cwd: task.worktreePath });
      const diff = await gitRun(["diff", "--cached", "--no-color"], { cwd: task.worktreePath });
      const p = join(task.worktreePath, "result.patch");
      writeFileSync(p, diff.stdout);
      return { workerId: task.id, status: "done", filesChanged: [`${task.subtaskId}.txt`], patchPath: p, stdoutTail: "", exitCode: 0, modelUsed: "kimi-k2.5", costUsd: 0.001, durationMs: 5 };
    }
  };
  const plan: Subtask[] = [{ id:"t1", desc:"x", complexity:"easy", fileSet:["a"], dependsOn:[] }];
  const conductor = new Conductor({ frontier: stubFrontier(plan), workerBackend: lockingWorker, repoRoot: repo, swarmHome: home, rebaseIntervalMs: 60_000 });
  const events: Update[] = [];
  for await (const u of conductor.run("x", new AbortController().signal)) events.push(u);
  const lockEvt = events.find(e => e.type === "worker_model_locked");
  expect(lockEvt).toBeDefined();
  if (lockEvt && lockEvt.type === "worker_model_locked") {
    expect(lockEvt.model).toBe("kimi-k2.5");
    expect(lockEvt.backend).toBe("locking");
  }
}, 30_000);

test("Conductor: frontier_model_locked is emitted when frontier invokes onEvent callback", async () => {
  const repo = await makeRepo();
  const home = mkdtempSync(join(tmpdir(), "home-"));
  const plan: Subtask[] = [{ id:"t1", desc:"hard task", complexity:"hard", fileSet:["a"], dependsOn:[] }];
  const lockingFrontier: FrontierCLI = {
    plan: async () => ({ subtasks: plan }),
    execute: async (s: Subtask, wp: string, _ctx?: string, onEvent?: (e: FrontierExecEvent) => void): Promise<Patch> => {
      if (onEvent) onEvent({ type: "model_locked", cli: "claude", model: "sonnet" });
      const file = join(wp, `f-${s.id}.txt`);
      writeFileSync(file, `f\n`);
      await gitRun(["add", "."], { cwd: wp });
      await gitRun(["commit", "-m", `f-${s.id}`], { cwd: wp });
      const diff = await gitRun(["format-patch", "-1", "--stdout"], { cwd: wp });
      const p = join(wp, `result-${s.id}.patch`);
      writeFileSync(p, diff.stdout);
      return { patchPath: p, filesChanged: [`f-${s.id}.txt`], costUsd: 0.05 };
    },
    stream: async function* (): AsyncIterable<FrontierEvent> { yield { type: "turn_end" }; },
    close: async () => {}
  };
  const conductor = new Conductor({ frontier: lockingFrontier, workerBackend: makeStubWorker(), repoRoot: repo, swarmHome: home, rebaseIntervalMs: 60_000 });
  const events: Update[] = [];
  for await (const u of conductor.run("x", new AbortController().signal)) events.push(u);
  const lockEvt = events.find(e => e.type === "frontier_model_locked");
  expect(lockEvt).toBeDefined();
  if (lockEvt && lockEvt.type === "frontier_model_locked") {
    expect(lockEvt.cli).toBe("claude");
    expect(lockEvt.model).toBe("sonnet");
  }
}, 30_000);

test("Conductor: worker progress chunk is relayed as worker_progress Update", async () => {
  const repo = await makeRepo();
  const home = mkdtempSync(join(tmpdir(), "home-"));
  const streamingWorker: WorkerBackend = {
    name: "streaming",
    async run(task: WorkerTask, _s: AbortSignal, onEvent): Promise<WorkerResult> {
      if (onEvent) onEvent({ type: "progress", chunk: "step 1\n" });
      if (onEvent) onEvent({ type: "progress", chunk: "step 2\n" });
      const file = join(task.worktreePath, `${task.subtaskId}.txt`);
      writeFileSync(file, `worked\n`);
      await gitRun(["add", "."], { cwd: task.worktreePath });
      const diff = await gitRun(["diff", "--cached", "--no-color"], { cwd: task.worktreePath });
      const p = join(task.worktreePath, "result.patch");
      writeFileSync(p, diff.stdout);
      return { workerId: task.id, status: "done", filesChanged: [`${task.subtaskId}.txt`], patchPath: p, stdoutTail: "", exitCode: 0, modelUsed: "stream", costUsd: 0, durationMs: 5 };
    }
  };
  const plan: Subtask[] = [{ id:"t1", desc:"x", complexity:"easy", fileSet:["a"], dependsOn:[] }];
  const conductor = new Conductor({ frontier: stubFrontier(plan), workerBackend: streamingWorker, repoRoot: repo, swarmHome: home, rebaseIntervalMs: 60_000 });
  const events: Update[] = [];
  for await (const u of conductor.run("x", new AbortController().signal)) events.push(u);
  const progress = events.filter(e => e.type === "worker_progress");
  expect(progress.length).toBe(2);
  if (progress[0].type === "worker_progress") expect(progress[0].chunk).toBe("step 1\n");
  if (progress[1].type === "worker_progress") expect(progress[1].chunk).toBe("step 2\n");
}, 30_000);

test("Conductor: frontier progress chunk is relayed as frontier_msg Update", async () => {
  const repo = await makeRepo();
  const home = mkdtempSync(join(tmpdir(), "home-"));
  const plan: Subtask[] = [{ id:"t1", desc:"hard task", complexity:"hard", fileSet:["a"], dependsOn:[] }];
  const streamingFrontier: FrontierCLI = {
    plan: async () => ({ subtasks: plan }),
    execute: async (s: Subtask, wp: string, _ctx?: string, onEvent?: (e: FrontierExecEvent) => void): Promise<Patch> => {
      if (onEvent) onEvent({ type: "progress", chunk: "thinking...\n" });
      if (onEvent) onEvent({ type: "progress", chunk: "writing...\n" });
      const file = join(wp, `f-${s.id}.txt`);
      writeFileSync(file, `f\n`);
      await gitRun(["add", "."], { cwd: wp });
      await gitRun(["commit", "-m", `f-${s.id}`], { cwd: wp });
      const diff = await gitRun(["format-patch", "-1", "--stdout"], { cwd: wp });
      const p = join(wp, `result-${s.id}.patch`);
      writeFileSync(p, diff.stdout);
      return { patchPath: p, filesChanged: [`f-${s.id}.txt`], costUsd: 0.05 };
    },
    stream: async function* (): AsyncIterable<FrontierEvent> { yield { type: "turn_end" }; },
    close: async () => {}
  };
  const conductor = new Conductor({ frontier: streamingFrontier, workerBackend: makeStubWorker(), repoRoot: repo, swarmHome: home, rebaseIntervalMs: 60_000 });
  const events: Update[] = [];
  for await (const u of conductor.run("x", new AbortController().signal)) events.push(u);
  const msgs = events.filter(e => e.type === "frontier_msg");
  expect(msgs.length).toBe(2);
  if (msgs[0].type === "frontier_msg") expect(msgs[0].chunk).toBe("thinking...\n");
  if (msgs[1].type === "frontier_msg") expect(msgs[1].chunk).toBe("writing...\n");
}, 30_000);

test("Conductor: frontier_rescued fires when worker fails then frontier succeeds", async () => {
  // Worker stub fails (empty patch) on the easy task → retagged-as-hard →
  // frontier stub succeeds. Expected: frontier_rescued event whose
  // rescuedWorkerId matches the failed worker's id (`w-t1`).
  const repo = await makeRepo();
  const home = mkdtempSync(join(tmpdir(), "home-"));
  const plan: Subtask[] = [
    { id:"t1", desc:"easy then rescued", complexity:"easy", fileSet:["a.ts"], dependsOn:[] }
  ];
  const failingWorker: WorkerBackend = {
    name: "failing",
    async run(task: WorkerTask, _s: AbortSignal): Promise<WorkerResult> {
      const p = join(task.worktreePath, "result.patch");
      writeFileSync(p, "");
      return { workerId: task.id, status: "done", filesChanged: [], patchPath: p, stdoutTail: "", exitCode: 0, modelUsed: "failing", costUsd: 0, durationMs: 1 };
    }
  };
  const rescuingFrontier: FrontierCLI = {
    plan: async () => ({ subtasks: plan }),
    execute: async (s: Subtask, wp: string, _ctx?: string, onEvent?: (e: FrontierExecEvent) => void): Promise<Patch> => {
      if (onEvent) onEvent({ type: "model_locked", cli: "claude", model: "sonnet" });
      const file = join(wp, `f-${s.id}.txt`);
      writeFileSync(file, "rescued\n");
      await gitRun(["add", "."], { cwd: wp });
      await gitRun(["commit", "-m", `f-${s.id}`], { cwd: wp });
      const diff = await gitRun(["format-patch", "-1", "--stdout"], { cwd: wp });
      const p = join(wp, `result-${s.id}.patch`);
      writeFileSync(p, diff.stdout);
      return { patchPath: p, filesChanged: [`f-${s.id}.txt`], costUsd: 0.05 };
    },
    stream: async function* (): AsyncIterable<FrontierEvent> { yield { type: "turn_end" }; },
    close: async () => {}
  };
  const conductor = new Conductor({ frontier: rescuingFrontier, workerBackend: failingWorker, repoRoot: repo, swarmHome: home, rebaseIntervalMs: 60_000 });
  const events: Update[] = [];
  for await (const u of conductor.run("x", new AbortController().signal)) events.push(u);
  const rescued = events.find(e => e.type === "frontier_rescued");
  expect(rescued).toBeDefined();
  if (rescued?.type === "frontier_rescued") {
    expect(rescued.subtaskId).toBe("t1");
    expect(rescued.rescuedWorkerId).toBe("w-t1");
    expect(rescued.cli).toBe("claude");
    expect(rescued.model).toBe("sonnet");
  }
}, 30_000);

test("Conductor: appends session summary to <repoRoot>/.swarm/memory.md on session_done", async () => {
  const repo = await makeRepo();
  const home = mkdtempSync(join(tmpdir(), "home-"));
  const plan: Subtask[] = [
    { id:"t1", desc:"first thing", complexity:"easy", fileSet:["a.ts"], dependsOn:[] }
  ];
  const conductor = new Conductor({
    frontier: stubFrontier(plan),
    workerBackend: makeStubWorker(),
    repoRoot: repo,
    swarmHome: home,
    rebaseIntervalMs: 60_000
  });
  for await (const _u of conductor.run("test task", new AbortController().signal)) {/* drain */}
  const memPath = join(repo, ".swarm", "memory.md");
  const exists = (await import("node:fs")).existsSync(memPath);
  expect(exists).toBe(true);
  const content = (await import("node:fs")).readFileSync(memPath, "utf8");
  expect(content).toContain("test task");
  expect(content).toContain("Completed: t1");
}, 30_000);

test("Conductor: second session's planner sees memory.md written by first session", async () => {
  const repo = await makeRepo();
  const home = mkdtempSync(join(tmpdir(), "home-"));

  // Run a first session that writes to memory.md.
  const plan1: Subtask[] = [
    { id:"t1", desc:"first session task", complexity:"easy", fileSet:["a.ts"], dependsOn:[] }
  ];
  const conductor1 = new Conductor({
    frontier: stubFrontier(plan1),
    workerBackend: makeStubWorker(),
    repoRoot: repo,
    swarmHome: home,
    rebaseIntervalMs: 60_000
  });
  for await (const _u of conductor1.run("first task", new AbortController().signal)) {}

  // Run a second session. Its planner should receive memory containing
  // "first task" content from the first session.
  const planCalls: { memory?: string }[] = [];
  const memoryCheckingFrontier: FrontierCLI = {
    plan: async (_u: string, ctx: RepoContext) => {
      planCalls.push({ memory: ctx.memory });
      return { subtasks: [] };
    },
    execute: async () => { throw new Error("not used"); },
    stream: async function* (): AsyncIterable<FrontierEvent> { yield { type: "turn_end" }; },
    close: async () => {}
  };
  const conductor2 = new Conductor({
    frontier: memoryCheckingFrontier,
    workerBackend: makeStubWorker(),
    repoRoot: repo,
    swarmHome: home,
    rebaseIntervalMs: 60_000
  });
  for await (const _u of conductor2.run("second task", new AbortController().signal)) {}

  expect(planCalls.length).toBe(1);
  expect(planCalls[0].memory).toBeTruthy();
  expect(planCalls[0].memory).toContain("first task");
}, 60_000);

test("Conductor: session_done carries completed and failed subtask IDs", async () => {
  // Mix of one easy (worker succeeds) + one hard (frontier throws). Expected:
  // session_done.completedSubtaskIds=["easy-1"], failedSubtaskIds=["hard-1"].
  const repo = await makeRepo();
  const home = mkdtempSync(join(tmpdir(), "home-"));
  const plan: Subtask[] = [
    { id:"easy-1", desc:"easy thing", complexity:"easy", fileSet:["a.ts"], dependsOn:[] },
    { id:"hard-1", desc:"hard thing", complexity:"hard", fileSet:["b.ts"], dependsOn:[] }
  ];
  const throwingFrontier: FrontierCLI = {
    plan: async () => ({ subtasks: plan }),
    execute: async (): Promise<Patch> => { throw new Error("simulated frontier failure"); },
    stream: async function* (): AsyncIterable<FrontierEvent> { yield { type: "turn_end" }; },
    close: async () => {}
  };
  const conductor = new Conductor({
    frontier: throwingFrontier,
    workerBackend: makeStubWorker(),
    repoRoot: repo,
    swarmHome: home,
    rebaseIntervalMs: 60_000
  });
  const events: Update[] = [];
  for await (const u of conductor.run("x", new AbortController().signal)) events.push(u);
  const last = events[events.length - 1];
  expect(last.type).toBe("session_done");
  if (last.type === "session_done") {
    expect(last.completedSubtaskIds).toEqual(["easy-1"]);
    expect(last.failedSubtaskIds).toEqual(["hard-1"]);
  }
}, 30_000);
