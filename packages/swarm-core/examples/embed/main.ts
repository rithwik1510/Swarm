/**
 * Headless smoke test for the @swarm/core public API.
 *
 * Imports ONLY from @swarm/core's public exports — no internals.
 * Verifies the package boundary is intact and Conductor runs end-to-end.
 *
 * Run from the package dir:
 *   bun run smoke
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execSync } from "node:child_process";
import {
  Conductor,
  type FrontierCLI, type WorkerBackend,
  type Subtask, type Patch, type FrontierEvent, type RepoContext,
  type WorkerTask, type WorkerResult
} from "@swarm/core";

// Set up a minimal git repo so the Conductor can create worktrees.
const repo = mkdtempSync(join(tmpdir(), "embed-"));
const home = mkdtempSync(join(tmpdir(), "embed-home-"));
execSync("git init -b main", { cwd: repo, stdio: "ignore" });
execSync('git config user.email "e@e"', { cwd: repo, stdio: "ignore" });
execSync('git config user.name "e"', { cwd: repo, stdio: "ignore" });
writeFileSync(join(repo, "README"), "x\n");
execSync("git add . && git commit -m init", { cwd: repo, stdio: "ignore" });

const plan: Subtask[] = [
  { id: "t1", desc: "rename function", complexity: "easy", fileSet: ["src/a.ts"], dependsOn: [] }
];

const stubFrontier: FrontierCLI = {
  async plan(_userTask: string, _repoCtx: RepoContext): Promise<Subtask[]> { return plan; },
  async execute(_s: Subtask, wp: string): Promise<Patch> {
    // Write an empty patch — runFrontier doesn't apply it, just records the path.
    const p = join(wp, "result.patch");
    writeFileSync(p, "");
    return { patchPath: p, filesChanged: [], costUsd: 0 };
  },
  async *stream(_execId: string): AsyncIterable<FrontierEvent> {
    yield { type: "turn_end" };
  },
  async close() {}
};

const stubWorker: WorkerBackend = {
  name: "stub",
  async run(task: WorkerTask, _signal: AbortSignal): Promise<WorkerResult> {
    // Write a non-empty patch so applyWorkerPatch succeeds.
    const file = join(task.worktreePath, `${task.subtaskId}.txt`);
    writeFileSync(file, `smoke: ${task.subtaskId}\n`);
    // Build a minimal unified diff manually (no git available synchronously here,
    // but we can use execSync since this is a smoke test).
    const { execSync: es } = await import("node:child_process");
    es("git add .", { cwd: task.worktreePath, stdio: "ignore" });
    const diff = es("git diff --cached --no-color", { cwd: task.worktreePath }).toString();
    const p = join(task.worktreePath, "result.patch");
    writeFileSync(p, diff);
    return {
      workerId: task.id, status: "done", filesChanged: [`${task.subtaskId}.txt`],
      patchPath: p, stdoutTail: "", exitCode: 0, modelUsed: "stub", costUsd: 0.001, durationMs: 5
    };
  }
};

const conductor = new Conductor({
  frontier: stubFrontier,
  workerBackend: stubWorker,
  repoRoot: repo,
  swarmHome: home,
  rebaseIntervalMs: 60_000
});

const ac = new AbortController();
let count = 0;
for await (const update of conductor.run("smoke task", ac.signal)) {
  console.log(JSON.stringify(update));
  count++;
}

if (count < 2) throw new Error(`expected at least 2 events, got ${count}`);
console.log(`\nemitted ${count} events; smoke OK.`);
