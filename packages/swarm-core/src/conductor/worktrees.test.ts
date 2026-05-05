import { test, expect, beforeEach } from "bun:test";
import { mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitRun } from "../git/wrapper.ts";
import { GitApplyMutex } from "../git/mutex.ts";
import { createWorktreeSet, removeWorktreeSet, addWorker, removeWorker } from "./worktrees.ts";

let repo: string;
let home: string;

beforeEach(async () => {
  repo = mkdtempSync(join(tmpdir(), "swarm-repo-"));
  home = mkdtempSync(join(tmpdir(), "swarm-home-"));
  for (const cmd of [
    ["init", "-b", "main"],
    ["config", "user.email", "t@t"],
    ["config", "user.name", "t"]
  ]) await gitRun(cmd, { cwd: repo });
  writeFileSync(join(repo, "README"), "x\n");
  await gitRun(["add", "."], { cwd: repo });
  await gitRun(["commit", "-m", "init"], { cwd: repo });
});

test("createWorktreeSet creates frontier and staging with README present", async () => {
  const mutex = new GitApplyMutex();
  const set = await createWorktreeSet({ repoRoot: repo, swarmHome: home, sessionId: "01HSESSION", mutex });
  expect(existsSync(join(set.frontier, "README"))).toBe(true);
  expect(existsSync(join(set.staging, "README"))).toBe(true);
  expect(set.workers).toEqual({});
  await removeWorktreeSet(set, repo, mutex);
  expect(existsSync(set.frontier)).toBe(false);
  expect(existsSync(set.staging)).toBe(false);
});

test("addWorker creates worktree with README; removeWorker cleans it up", async () => {
  const mutex = new GitApplyMutex();
  const set = await createWorktreeSet({ repoRoot: repo, swarmHome: home, sessionId: "01HADD", mutex });
  const w = await addWorker(set, repo, "w1", mutex);
  expect(existsSync(join(w.path, "README"))).toBe(true);
  expect(set.workers["w1"]).toBe(w);
  await removeWorker(set, repo, "w1", mutex);
  expect(existsSync(w.path)).toBe(false);
  expect(set.workers["w1"]).toBeUndefined();
  await removeWorktreeSet(set, repo, mutex);
});

test("removeWorktreeSet with removeStaging:false leaves staging branch + worktree alive", async () => {
  const mutex = new GitApplyMutex();
  const set = await createWorktreeSet({ repoRoot: repo, swarmHome: home, sessionId: "01HKEEP", mutex });
  await removeWorktreeSet(set, repo, mutex, { removeStaging: false });
  expect(existsSync(set.staging)).toBe(true);
  const r = await gitRun(["rev-parse", "--verify", set.stagingBranch], { cwd: repo });
  expect(r.exitCode).toBe(0);
  expect(existsSync(set.frontier)).toBe(false);
  // Cleanup
  await removeWorktreeSet(set, repo, mutex);
}, 30_000);
