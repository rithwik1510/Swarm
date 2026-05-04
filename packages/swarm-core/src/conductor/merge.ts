import { gitRun } from "../git/wrapper.ts";
import { GitApplyMutex } from "../git/mutex.ts";

export interface DiffOpts {
  repoRoot: string;
  baseBranch: string;
  stagingBranch: string;
  mutex: GitApplyMutex;
}

export interface MergeOpts extends DiffOpts {}

export interface MergeResult {
  merged: boolean;
  reason: string;
}

/**
 * Returns the unified diff `<base>..<staging>`. Used to render the merge-review
 * preview before the user approves or rejects.
 */
export async function stagingDiff(opts: DiffOpts): Promise<string> {
  return opts.mutex.run(async () => {
    const r = await gitRun(["diff", "--no-color", `${opts.baseBranch}..${opts.stagingBranch}`], { cwd: opts.repoRoot });
    return r.stdout;
  });
}

/**
 * Performs `git checkout <base> && git merge --ff-only <staging>` under the mutex.
 * Falls back to a regular merge if ff-only fails (e.g., diverged history).
 * Returns merged=false on conflict — the user must decide what to do.
 */
export async function mergeStagingIntoBranch(opts: MergeOpts): Promise<MergeResult> {
  return opts.mutex.run(async () => {
    const co = await gitRun(["checkout", opts.baseBranch], { cwd: opts.repoRoot });
    if (co.exitCode !== 0) return { merged: false, reason: co.stderr.trim() || "checkout failed" };
    const merge = await gitRun(["merge", "--ff-only", opts.stagingBranch], { cwd: opts.repoRoot });
    if (merge.exitCode !== 0) {
      const mergeReg = await gitRun(["merge", "--no-edit", opts.stagingBranch], { cwd: opts.repoRoot });
      if (mergeReg.exitCode !== 0) {
        await gitRun(["merge", "--abort"], { cwd: opts.repoRoot }).catch(() => {});
        return { merged: false, reason: mergeReg.stderr.trim() || "merge failed" };
      }
    }
    return { merged: true, reason: "" };
  });
}
