import { test, expect } from "bun:test";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitRun } from "../git/wrapper.ts";
import { GitApplyMutex } from "../git/mutex.ts";
import { createWorktreeSet, removeWorktreeSet, addWorker } from "./worktrees.ts";
import { applyWorkerPatch } from "./staging.ts";
import { stagingDiff, mergeStagingIntoBranch } from "./merge.ts";

async function setupRepoWithStagedWork(): Promise<{ repo: string; home: string; mutex: GitApplyMutex; sessionId: string; stagingBranch: string }> {
  const repo = mkdtempSync(join(tmpdir(), "merge-"));
  const home = mkdtempSync(join(tmpdir(), "merge-h-"));
  for (const cmd of [["init","-b","main"],["config","user.email","t@t"],["config","user.name","t"]]) await gitRun(cmd, { cwd: repo });
  writeFileSync(join(repo, "f.txt"), "v1\n");
  await gitRun(["add","."], { cwd: repo });
  await gitRun(["commit","-m","init"], { cwd: repo });

  const mutex = new GitApplyMutex();
  const sessionId = "01HMERGE";
  const set = await createWorktreeSet({ repoRoot: repo, swarmHome: home, sessionId, mutex });
  const w = await addWorker(set, repo, "w1", mutex);

  writeFileSync(join(w.path, "f.txt"), "v2\n");
  writeFileSync(join(w.path, "new.txt"), "hello\n");
  await gitRun(["add", "."], { cwd: w.path });
  await gitRun(["commit", "-m", "w1"], { cwd: w.path });
  const diff = await gitRun(["format-patch", "-1", "--stdout"], { cwd: w.path });
  const patchPath = join(w.path, "result.patch");
  writeFileSync(patchPath, diff.stdout);
  const ar = await applyWorkerPatch({ stagingPath: set.staging, patchPath, mutex });
  expect(ar.applied).toBe(true);

  return { repo, home, mutex, sessionId, stagingBranch: set.stagingBranch };
}

test("stagingDiff returns a non-empty diff between main and the staging branch", async () => {
  const ctx = await setupRepoWithStagedWork();
  const diff = await stagingDiff({ repoRoot: ctx.repo, baseBranch: "main", stagingBranch: ctx.stagingBranch, mutex: ctx.mutex });
  expect(diff.length).toBeGreaterThan(0);
  expect(diff).toContain("f.txt");
  expect(diff).toContain("new.txt");
  expect(diff).toContain("+v2");
});

test("mergeStagingIntoBranch fast-forwards main to staging when there are no conflicts", async () => {
  const ctx = await setupRepoWithStagedWork();
  const result = await mergeStagingIntoBranch({ repoRoot: ctx.repo, baseBranch: "main", stagingBranch: ctx.stagingBranch, mutex: ctx.mutex });
  expect(result.merged).toBe(true);
  await gitRun(["checkout", "main"], { cwd: ctx.repo });
  expect(readFileSync(join(ctx.repo, "f.txt"), "utf8").replace(/\r\n/g, "\n")).toBe("v2\n");
  expect(existsSync(join(ctx.repo, "new.txt"))).toBe(true);
});

test("mergeStagingIntoBranch returns merged=false with reason on conflict", async () => {
  const ctx = await setupRepoWithStagedWork();
  await gitRun(["checkout", "main"], { cwd: ctx.repo });
  writeFileSync(join(ctx.repo, "f.txt"), "main-divergent\n");
  await gitRun(["add", "."], { cwd: ctx.repo });
  await gitRun(["commit", "-m", "diverge"], { cwd: ctx.repo });

  const result = await mergeStagingIntoBranch({ repoRoot: ctx.repo, baseBranch: "main", stagingBranch: ctx.stagingBranch, mutex: ctx.mutex });
  expect(result.merged).toBe(false);
  expect(result.reason.length).toBeGreaterThan(0);
});
