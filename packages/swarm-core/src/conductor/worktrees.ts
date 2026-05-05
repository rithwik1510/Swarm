import { join } from "node:path";
import { rmSync } from "node:fs";
import { gitRun } from "../git/wrapper.ts";
import { GitApplyMutex } from "../git/mutex.ts";

export interface WorktreeSet {
  sessionId: string;
  root: string;
  frontier: string;
  staging: string;
  frontierBranch: string;
  stagingBranch: string;
  workers: Record<string, WorkerWorktree>;
}

export interface WorkerWorktree {
  workerId: string;
  path: string;
  branch: string;
}

export interface CreateOpts {
  repoRoot: string;
  swarmHome: string;
  sessionId: string;
  mutex: GitApplyMutex;
}

export async function createWorktreeSet(opts: CreateOpts): Promise<WorktreeSet> {
  const root = join(opts.swarmHome, `sess-${opts.sessionId}`);
  const frontier = join(root, "frontier");
  const staging = join(root, "staging");
  const frontierBranch = `swarm/${opts.sessionId}/frontier`;
  const stagingBranch = `swarm/${opts.sessionId}/staging`;
  await opts.mutex.run(async () => {
    const r1 = await gitRun(["worktree", "add", "-b", frontierBranch, frontier, "HEAD"], { cwd: opts.repoRoot });
    if (r1.exitCode !== 0) throw new Error(`worktree add frontier: ${r1.stderr}`);
    const r2 = await gitRun(["worktree", "add", "-b", stagingBranch, staging, frontierBranch], { cwd: opts.repoRoot });
    if (r2.exitCode !== 0) throw new Error(`worktree add staging: ${r2.stderr}`);
  });
  return { sessionId: opts.sessionId, root, frontier, staging, frontierBranch, stagingBranch, workers: {} };
}

export async function addWorker(set: WorktreeSet, repoRoot: string, workerId: string, mutex: GitApplyMutex): Promise<WorkerWorktree> {
  const path = join(set.root, workerId);
  const branch = `swarm/${set.sessionId}/${workerId}`;
  await mutex.run(async () => {
    const r = await gitRun(["worktree", "add", "-b", branch, path, set.stagingBranch], { cwd: repoRoot });
    if (r.exitCode !== 0) throw new Error(`worktree add ${workerId}: ${r.stderr}`);
  });
  const w: WorkerWorktree = { workerId, path, branch };
  set.workers[workerId] = w;
  return w;
}

export async function removeWorker(set: WorktreeSet, repoRoot: string, workerId: string, mutex: GitApplyMutex): Promise<void> {
  const w = set.workers[workerId];
  if (!w) return;
  await mutex.run(async () => {
    await gitRun(["worktree", "remove", "--force", w.path], { cwd: repoRoot });
    await gitRun(["branch", "-D", w.branch], { cwd: repoRoot }).catch(() => {});
  });
  delete set.workers[workerId];
}

export interface RemoveOpts {
  /** Whether to also remove the staging worktree + branch. Default: true. */
  removeStaging?: boolean;
}

export async function removeWorktreeSet(set: WorktreeSet, repoRoot: string, mutex: GitApplyMutex, opts: RemoveOpts = {}): Promise<void> {
  const removeStaging = opts.removeStaging !== false;
  for (const id of Object.keys(set.workers)) await removeWorker(set, repoRoot, id, mutex);
  await mutex.run(async () => {
    if (removeStaging) {
      await gitRun(["worktree", "remove", "--force", set.staging], { cwd: repoRoot }).catch(() => {});
    }
    await gitRun(["worktree", "remove", "--force", set.frontier], { cwd: repoRoot }).catch(() => {});
    if (removeStaging) {
      await gitRun(["branch", "-D", set.stagingBranch], { cwd: repoRoot }).catch(() => {});
    }
    await gitRun(["branch", "-D", set.frontierBranch], { cwd: repoRoot }).catch(() => {});
  });
  if (removeStaging) {
    try { rmSync(set.root, { recursive: true, force: true }); } catch {}
  }
}
