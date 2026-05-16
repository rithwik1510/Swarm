/**
 * Phase 2 smoke test: stub adapters drive a session that PERSISTS.
 * - Opens an ephemeral SQLite store.
 * - Calls applyUpdateToStore for every Update.
 * - Verifies the persist row exists after session_done.
 *
 * NOTE: The merge-review step (stagingDiff + mergeStagingIntoBranch) is NOT
 * exercised here because the Conductor's finally block removes the staging
 * branch before this loop completes. Merge integration is tested in the plugin
 * where the Conductor lifecycle is controlled (Phase 2, Task 12).
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execSync } from "node:child_process";
import {
  Conductor, openStore, applyUpdateToStore, newId,
  type FrontierCLI, type PlanResult, type WorkerBackend,
  type Subtask, type Patch, type FrontierEvent, type RepoContext,
  type WorkerTask, type WorkerResult,
  type BridgeContext, type Update
} from "@swarm/core";

// Set up a minimal git repo so the Conductor can create worktrees.
const repo = mkdtempSync(join(tmpdir(), "embed-"));
const home = mkdtempSync(join(tmpdir(), "embed-home-"));
execSync("git init -b main", { cwd: repo, stdio: "ignore" });
execSync('git config user.email "e@e"', { cwd: repo, stdio: "ignore" });
execSync('git config user.name "e"', { cwd: repo, stdio: "ignore" });
writeFileSync(join(repo, "README"), "x\n");
execSync("git add . && git commit -m init", { cwd: repo, stdio: "ignore" });

const stubFrontier: FrontierCLI = {
  async plan(_userTask: string, _repoCtx: RepoContext): Promise<PlanResult> {
    return { subtasks: [{ id: "t1", desc: "rename function", complexity: "easy", fileSet: ["src/a.ts"], dependsOn: [] }] };
  },
  async execute(_s: Subtask, wp: string, _ctx?: string, onEvent?: (e: { type: "model_locked"; cli: string; model: string }) => void): Promise<Patch> {
    if (onEvent) onEvent({ type: "model_locked", cli: "claude", model: "sonnet" });
    const p = join(wp, "result.patch");
    writeFileSync(p, "");
    return { patchPath: p, filesChanged: [], costUsd: 0 };
  },
  async *stream(_execId: string): AsyncIterable<FrontierEvent> { yield { type: "turn_end" }; },
  async close() {}
};

const stubWorker: WorkerBackend = {
  name: "stub",
  async run(task: WorkerTask, _signal: AbortSignal, onEvent?: (e: { type: "model_locked"; model: string }) => void): Promise<WorkerResult> {
    if (onEvent) onEvent({ type: "model_locked", model: "kimi-k2.5" });
    const file = join(task.worktreePath, `${task.subtaskId}.txt`);
    writeFileSync(file, `smoke: ${task.subtaskId}\n`);
    const { execSync: es } = await import("node:child_process");
    es("git add .", { cwd: task.worktreePath, stdio: "ignore" });
    const diff = es("git diff --cached --no-color", { cwd: task.worktreePath }).toString();
    const p = join(task.worktreePath, "result.patch");
    writeFileSync(p, diff);
    return {
      workerId: task.id, status: "done", filesChanged: [`${task.subtaskId}.txt`],
      patchPath: p, stdoutTail: "ok", exitCode: 0, modelUsed: "kimi-k2.5", costUsd: 0.001, durationMs: 5
    };
  }
};

const store = openStore({ path: ":memory:" });
const conductor = new Conductor({
  frontier: stubFrontier,
  workerBackend: stubWorker,
  repoRoot: repo,
  swarmHome: home,
  rebaseIntervalMs: 60_000
});
const ac = new AbortController();

const ctx: BridgeContext = {
  sessionId: newId(),
  turnId: newId(),
  projectName: "embed-smoke",
  projectPath: repo,
  frontierCli: "claude",
  workerIdToRowId: new Map(),
  workerStdouts: new Map(),
  frontierTranscript: { value: "" }
};

let count = 0;
const modelLockEvents: Update[] = [];

for await (const u of conductor.run("smoke task", ac.signal)) {
  await applyUpdateToStore(store, u, ctx);
  if (u.type === "worker_model_locked" || u.type === "frontier_model_locked") {
    modelLockEvents.push(u);
  }
  console.log(JSON.stringify(u));
  count++;
}

if (count < 2) throw new Error(`expected at least 2 events, got ${count}`);
console.log(`\nemitted ${count} events; persisted ${ctx.workerIdToRowId.size} workers.`);

const recent = await store.recentSessions(10);
console.log(`persisted sessions: ${recent.length}`);
if (recent.length !== 1) throw new Error(`expected 1 session row, got ${recent.length}`);
console.log(`session: ${recent[0].id} task="${recent[0].userTask}" cost=$${recent[0].totalCostUsd}`);

if (modelLockEvents.length === 0) {
  console.log("WARNING: no model_locked events seen (stubs may not emit them)");
} else {
  console.log(`model_lock events: ${modelLockEvents.map(e => JSON.stringify(e)).join(", ")}`);
}

store.close();
console.log("\nsmoke OK.");
