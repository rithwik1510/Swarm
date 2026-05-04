import { test, expect } from "bun:test";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitRun } from "../git/wrapper.ts";
import { GitApplyMutex } from "../git/mutex.ts";
import { createWorktreeSet, removeWorktreeSet, addWorker } from "./worktrees.ts";
import { applyWorkerPatch } from "./staging.ts";

async function setupRepo(): Promise<string> {
  const repo = mkdtempSync(join(tmpdir(), "stg-"));
  for (const cmd of [["init","-b","main"],["config","user.email","t@t"],["config","user.name","t"]]) await gitRun(cmd, { cwd: repo });
  writeFileSync(join(repo, "f.txt"), "v1\n");
  await gitRun(["add","."], { cwd: repo });
  await gitRun(["commit","-m","init"], { cwd: repo });
  return repo;
}

test("applyWorkerPatch applies a clean patch into staging", async () => {
  const repo = await setupRepo();
  const home = mkdtempSync(join(tmpdir(), "h-"));
  const mutex = new GitApplyMutex();
  const set = await createWorktreeSet({ repoRoot: repo, swarmHome: home, sessionId: "01H1", mutex });
  const w = await addWorker(set, repo, "w1", mutex);

  writeFileSync(join(w.path, "f.txt"), "v2\n");
  await gitRun(["add","."], { cwd: w.path });
  await gitRun(["commit","-m","w1"], { cwd: w.path });
  const diff = await gitRun(["format-patch", "-1", "--stdout"], { cwd: w.path });
  const patchPath = join(w.path, "result.patch");
  writeFileSync(patchPath, diff.stdout);

  const result = await applyWorkerPatch({ stagingPath: set.staging, patchPath, mutex });
  expect(result.applied).toBe(true);
  expect(readFileSync(join(set.staging, "f.txt"), "utf8").replace(/\r\n/g, "\n")).toBe("v2\n");
  await removeWorktreeSet(set, repo, mutex);
});

test("applyWorkerPatch returns applied=false when patch context does not match", async () => {
  const repo = await setupRepo();
  const home = mkdtempSync(join(tmpdir(), "h-"));
  const mutex = new GitApplyMutex();
  const set = await createWorktreeSet({ repoRoot: repo, swarmHome: home, sessionId: "01H2", mutex });

  // Patch modifies f.txt but expects wrong context line — apply must fail
  const patchPath = join(set.staging, "bad.patch");
  writeFileSync(patchPath, [
    "diff --git a/f.txt b/f.txt",
    "--- a/f.txt",
    "+++ b/f.txt",
    "@@ -1 +1 @@",
    "-wrong context that does not exist",
    "+new content",
    ""
  ].join("\n"));

  const result = await applyWorkerPatch({ stagingPath: set.staging, patchPath, mutex });
  expect(result.applied).toBe(false);
  expect(result.reason.length).toBeGreaterThan(0);
  await removeWorktreeSet(set, repo, mutex);
});

test("applyWorkerPatch rejects an empty patch with a clear reason", async () => {
  const repo = await setupRepo();
  const home = mkdtempSync(join(tmpdir(), "h-"));
  const mutex = new GitApplyMutex();
  const set = await createWorktreeSet({ repoRoot: repo, swarmHome: home, sessionId: "01H3", mutex });
  const patchPath = join(set.staging, "empty.patch");
  writeFileSync(patchPath, "");

  const result = await applyWorkerPatch({ stagingPath: set.staging, patchPath, mutex });
  expect(result.applied).toBe(false);
  expect(result.reason).toMatch(/no changes/i);
  await removeWorktreeSet(set, repo, mutex);
});
