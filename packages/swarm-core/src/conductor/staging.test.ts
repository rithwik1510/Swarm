import { test, expect } from "bun:test";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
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

// ── verify gate tests ──────────────────────────────────────────────────────

const isWindows = process.platform === "win32";

/** Build a clean repo + staged worktree with a.txt = "hello\n" */
async function setupVerifyRepo(): Promise<{ repo: string; set: Awaited<ReturnType<typeof createWorktreeSet>>; mutex: GitApplyMutex; patchPath: string }> {
  const repo = mkdtempSync(join(tmpdir(), "vfy-"));
  const mutex = new GitApplyMutex();
  for (const cmd of [["init","-b","main"],["config","user.email","t@t"],["config","user.name","t"]]) await gitRun(cmd, { cwd: repo });
  writeFileSync(join(repo, "a.txt"), "hello\n");
  await gitRun(["add","."], { cwd: repo });
  await gitRun(["commit","-m","init"], { cwd: repo });

  const home = mkdtempSync(join(tmpdir(), "vh-"));
  const set = await createWorktreeSet({ repoRoot: repo, swarmHome: home, sessionId: "vfy1", mutex });

  // Create a worker worktree, change a.txt, format-patch into patchPath
  const w = await addWorker(set, repo, "wv1", mutex);
  writeFileSync(join(w.path, "a.txt"), "world\n");
  await gitRun(["add","."], { cwd: w.path });
  await gitRun(["commit","-m","wv1"], { cwd: w.path });
  const diff = await gitRun(["format-patch", "-1", "--stdout"], { cwd: w.path });
  const patchPath = join(w.path, "result.patch");
  writeFileSync(patchPath, diff.stdout);

  return { repo, set, mutex, patchPath };
}

test("applyWorkerPatch: verify exit 0 accepts patch", async () => {
  const { repo, set, mutex, patchPath } = await setupVerifyRepo();
  const verifyCommand = isWindows ? "cmd /c exit 0" : "true";
  const result = await applyWorkerPatch({ stagingPath: set.staging, patchPath, mutex, verifyCommand, verifyTimeoutMs: 5000 });
  expect(result.applied).toBe(true);
  const content = readFileSync(join(set.staging, "a.txt"), "utf8").replace(/\r\n/g, "\n");
  expect(content).toBe("world\n");
  await removeWorktreeSet(set, repo, mutex);
});

test("applyWorkerPatch: verify exit non-zero rejects patch + reverts", async () => {
  const { repo, set, mutex, patchPath } = await setupVerifyRepo();
  const verifyCommand = isWindows ? "cmd /c exit 1" : "false";
  const result = await applyWorkerPatch({ stagingPath: set.staging, patchPath, mutex, verifyCommand, verifyTimeoutMs: 5000 });
  expect(result.applied).toBe(false);
  expect(result.reason).toMatch(/verify failed/i);
  // git reset --hard restores a.txt to the initial commit state ("hello\n"), not deletes it
  const content = existsSync(join(set.staging, "a.txt"))
    ? readFileSync(join(set.staging, "a.txt"), "utf8").replace(/\r\n/g, "\n")
    : null;
  expect(content).toBe("hello\n"); // reverted to original, not "world\n"
  await removeWorktreeSet(set, repo, mutex);
});

test("applyWorkerPatch: verify timeout rejects patch quickly", async () => {
  const { repo, set, mutex, patchPath } = await setupVerifyRepo();
  const verifyCommand = isWindows
    ? "powershell -Command Start-Sleep -Seconds 3"
    : "sleep 3";
  const t0 = Date.now();
  const result = await applyWorkerPatch({ stagingPath: set.staging, patchPath, mutex, verifyCommand, verifyTimeoutMs: 500 });
  const elapsed = Date.now() - t0;
  expect(elapsed).toBeLessThan(2500);
  expect(result.applied).toBe(false);
  expect(result.reason).toMatch(/timed out/i);
  await removeWorktreeSet(set, repo, mutex);
});
