import { test, expect } from "bun:test";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitRun } from "../git/wrapper.ts";
import { buildRepoContext } from "./repo-context.ts";

async function initRepo(files: string[]): Promise<string> {
  const repo = mkdtempSync(join(tmpdir(), "ctx-"));
  for (const cmd of [["init","-b","main"],["config","user.email","t@t"],["config","user.name","t"]]) await gitRun(cmd, { cwd: repo });
  for (const f of files) {
    mkdirSync(join(repo, f.split("/").slice(0,-1).join("/")), { recursive: true });
    writeFileSync(join(repo, f), "");
  }
  await gitRun(["add","."], { cwd: repo });
  await gitRun(["commit","-m","init"], { cwd: repo });
  return repo;
}

test("lists tracked files in tree string", async () => {
  const repo = await initRepo(["README.md","src/a.ts","src/b.ts"]);
  const ctx = await buildRepoContext(repo, repo);
  expect(ctx.rootPath).toBe(repo);
  expect(ctx.tree).toContain("README.md");
  expect(ctx.tree).toContain("src/a.ts");
});

test("caps output at 500 paths with truncation note", async () => {
  const files = Array.from({length:600}, (_,i) => `f${i}.txt`);
  const repo = await initRepo(files);
  const ctx = await buildRepoContext(repo, repo);
  const lines = ctx.tree.split("\n").filter(l => l.length > 0);
  expect(lines.length).toBeLessThanOrEqual(501);
  expect(ctx.tree).toContain("truncated");
});
