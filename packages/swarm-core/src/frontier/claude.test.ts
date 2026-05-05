import { test, expect } from "bun:test";
import { mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitRun } from "../git/wrapper.ts";
import { commitWorktreeChanges } from "./claude.ts";

async function makeRepo(): Promise<string> {
  const repo = mkdtempSync(join(tmpdir(), "frontier-commit-"));
  await gitRun(["init", "-b", "main"], { cwd: repo });
  await gitRun(["config", "user.email", "t@t"], { cwd: repo });
  await gitRun(["config", "user.name", "t"], { cwd: repo });
  writeFileSync(join(repo, "README"), "x\n");
  await gitRun(["add", "."], { cwd: repo });
  await gitRun(["commit", "-m", "init"], { cwd: repo });
  return repo;
}

test("commitWorktreeChanges commits dirty working tree with a message", async () => {
  const repo = await makeRepo();
  writeFileSync(join(repo, "new.txt"), "hello\n");
  await commitWorktreeChanges(repo, "frontier: add new.txt");
  // After commit: working tree clean
  const status = await gitRun(["status", "--porcelain"], { cwd: repo });
  expect(status.stdout.trim()).toBe("");
  // Latest commit message matches
  const log = await gitRun(["log", "-1", "--format=%s"], { cwd: repo });
  expect(log.stdout.trim()).toBe("frontier: add new.txt");
});

test("commitWorktreeChanges is a no-op on a clean tree (no empty commit)", async () => {
  const repo = await makeRepo();
  const beforeLog = await gitRun(["log", "--format=%H"], { cwd: repo });
  await commitWorktreeChanges(repo, "frontier: nothing");
  const afterLog = await gitRun(["log", "--format=%H"], { cwd: repo });
  expect(afterLog.stdout).toBe(beforeLog.stdout);
});
