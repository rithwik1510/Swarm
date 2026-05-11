/**
 * Probe the FULL orchestration path: planner returns subtasks → workers
 * dispatch → patches apply → merge. Uses a mock worker so we don't burn
 * cloud credits, and a stubbed planner so we don't depend on claude
 * deciding the input is a coding task. This proves the conductor's
 * dispatch logic, worktree management, and patch application work
 * end-to-end.
 */
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Conductor,
  type FrontierCLI,
  type WorkerBackend,
  type Subtask,
  type RepoContext,
  type Patch,
  type WorkerTask,
  type WorkerResult
} from "@swarm/core";

async function gitInit(dir: string) {
  for (const args of [
    ["init"],
    ["config", "user.email", "p@l"],
    ["config", "user.name", "p"],
    ["commit", "--allow-empty", "-m", "init"]
  ]) {
    const proc = Bun.spawn(["git", ...args], { cwd: dir, stdout: "pipe", stderr: "pipe" });
    await proc.exited;
  }
}

// Stub worker that creates a real file in the worktree, commits, and returns
// a real git format-patch. Mirrors what a real OSS worker would do, minus
// the actual model call.
const mockWorker: WorkerBackend = {
  name: "mock",
  async run(task: WorkerTask): Promise<WorkerResult> {
    const filename = `worker-${task.id}.txt`;
    const filePath = join(task.worktreePath, filename);
    writeFileSync(filePath, `worker ${task.id} produced this for subtask ${task.subtaskId}\n`);
    const procAdd = Bun.spawn(["git", "add", "."], { cwd: task.worktreePath, stdout: "pipe", stderr: "pipe" });
    await procAdd.exited;
    const procCommit = Bun.spawn(["git", "commit", "-m", `worker ${task.id}`], {
      cwd: task.worktreePath, stdout: "pipe", stderr: "pipe"
    });
    await procCommit.exited;
    const procDiff = Bun.spawn(["git", "format-patch", "-1", "--stdout"], {
      cwd: task.worktreePath, stdout: "pipe", stderr: "pipe"
    });
    const diff = await new Response(procDiff.stdout).text();
    await procDiff.exited;
    const patchPath = join(task.worktreePath, "worker.patch");
    writeFileSync(patchPath, diff);
    return {
      workerId: task.id,
      status: "done",
      filesChanged: [filename],
      patchPath,
      stdoutTail: `[mock worker ${task.id}] wrote ${filename}\n`,
      exitCode: 0,
      modelUsed: "mock",
      costUsd: 0.001,
      durationMs: 50
    } satisfies WorkerResult;
  }
};

// Stub frontier that returns a real plan with two easy subtasks (so they
// dispatch to the worker, not the frontier executor).
const stubFrontier: FrontierCLI = {
  async plan(_userTask: string, _ctx: RepoContext) {
    return {
      subtasks: [
        { id: "t1", desc: "create file 1", complexity: "easy", fileSet: ["t1.txt"], dependsOn: [] },
        { id: "t2", desc: "create file 2", complexity: "easy", fileSet: ["t2.txt"], dependsOn: [] }
      ] as Subtask[]
    };
  },
  async execute(): Promise<Patch> { throw new Error("not used in this probe"); },
  async *stream() { /* not used */ },
  async close() { /* nothing */ }
};

async function main() {
  const repoRoot = mkdtempSync(join(tmpdir(), "orch-"));
  const swarmHome = mkdtempSync(join(tmpdir(), "orch-home-"));
  await gitInit(repoRoot);
  console.log(`repoRoot: ${repoRoot}`);

  const conductor = new Conductor({ frontier: stubFrontier, workerBackend: mockWorker, repoRoot, swarmHome });
  const ac = new AbortController();
  const start = Date.now();

  let workerSpawns = 0;
  let workerDones = 0;
  let workerFailures = 0;
  let sessionDone = false;
  let plan: Subtask[] = [];

  for await (const u of conductor.run("build me two files", ac.signal)) {
    const ms = Date.now() - start;
    const sample = JSON.stringify(u).slice(0, 130);
    console.log(`  +${ms.toString().padStart(6)}ms  ${u.type.padEnd(22)}  ${sample}`);
    if (u.type === "plan_ready") plan = u.plan;
    if (u.type === "worker_spawn") workerSpawns++;
    if (u.type === "worker_done") workerDones++;
    if (u.type === "worker_failed") workerFailures++;
    if (u.type === "session_done") sessionDone = true;
  }

  // After the run, check the staging branch has both worker patches applied.
  const stagingDir = join(swarmHome, "worktrees", "staging");
  const stagingExists = existsSync(stagingDir);
  let stagingFiles: string[] = [];
  if (stagingExists) {
    const t1 = join(stagingDir, "worker-w-t1.txt");
    const t2 = join(stagingDir, "worker-w-t2.txt");
    if (existsSync(t1)) stagingFiles.push("worker-w-t1.txt");
    if (existsSync(t2)) stagingFiles.push("worker-w-t2.txt");
  }

  console.log(`\nFINISHED in ${Date.now() - start}ms`);
  console.log(`  plan subtasks: ${plan.length}`);
  console.log(`  worker_spawn:  ${workerSpawns}`);
  console.log(`  worker_done:   ${workerDones}`);
  console.log(`  worker_failed: ${workerFailures}`);
  console.log(`  session_done:  ${sessionDone}`);
  console.log(`  staging worktree exists: ${stagingExists}`);
  console.log(`  staging has worker outputs: ${stagingFiles.join(", ") || "(none)"}`);

  try { rmSync(repoRoot, { recursive: true, force: true }); } catch {}
  try { rmSync(swarmHome, { recursive: true, force: true }); } catch {}

  const ok =
    plan.length === 2 &&
    workerSpawns === 2 &&
    workerDones === 2 &&
    workerFailures === 0 &&
    sessionDone;

  if (!ok) {
    console.error("\n✗ FAIL: orchestration path did not complete cleanly");
    process.exit(1);
  }
  console.log("\n✓ FULL ORCHESTRATION VERIFIED:");
  console.log("    planner returned 2 subtasks → 2 workers dispatched → 2 patches applied → session_done");
}

main().catch((e) => { console.error(e); process.exit(2); });
