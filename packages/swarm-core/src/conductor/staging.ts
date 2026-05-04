import { gitRun } from "../git/wrapper.ts";
import { GitApplyMutex } from "../git/mutex.ts";
import { statSync, readFileSync } from "node:fs";

export interface ApplyOpts {
  stagingPath: string;
  patchPath: string;
  mutex: GitApplyMutex;
}

export interface ApplyResult {
  applied: boolean;
  reason: string;
}

export async function applyWorkerPatch(opts: ApplyOpts): Promise<ApplyResult> {
  return opts.mutex.run(async () => {
    let patchSize = 0;
    try { patchSize = statSync(opts.patchPath).size; } catch { return { applied: false, reason: "patch file not found" }; }
    if (patchSize === 0 || readFileSync(opts.patchPath, "utf8").trim().length === 0) {
      return { applied: false, reason: "worker produced no changes" };
    }

    const apply = await gitRun(["apply", "--3way", "--whitespace=nowarn", opts.patchPath], { cwd: opts.stagingPath });
    if (apply.exitCode !== 0) {
      await gitRun(["reset", "--hard"], { cwd: opts.stagingPath });
      return { applied: false, reason: apply.stderr.trim() || "git apply failed" };
    }
    await gitRun(["add", "-A"], { cwd: opts.stagingPath });
    const status = await gitRun(["status", "--porcelain"], { cwd: opts.stagingPath });
    if (status.stdout.trim().length === 0) {
      return { applied: false, reason: "worker produced no changes (patch was a no-op)" };
    }
    const commit = await gitRun(["commit", "-m", "swarm: worker patch"], { cwd: opts.stagingPath });
    if (commit.exitCode !== 0) {
      return { applied: false, reason: commit.stderr.trim() };
    }
    return { applied: true, reason: "" };
  });
}

export interface RebaseOpts {
  stagingPath: string;
  frontierBranch: string;
  mutex: GitApplyMutex;
}

export async function rebaseStagingOnFrontier(opts: RebaseOpts): Promise<{ ok: boolean; reason: string }> {
  return opts.mutex.run(async () => {
    const r = await gitRun(["rebase", opts.frontierBranch], { cwd: opts.stagingPath });
    if (r.exitCode !== 0) {
      await gitRun(["rebase", "--abort"], { cwd: opts.stagingPath });
      return { ok: false, reason: r.stderr.trim() };
    }
    return { ok: true, reason: "" };
  });
}
