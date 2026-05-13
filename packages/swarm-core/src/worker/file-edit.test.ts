import { test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { applyWorkerOutput, buildWorkerUserMessage, buildContextBrief, buildFrontierOssFeedback } from "./file-edit.ts";
import type { Subtask } from "../frontier/types.ts";

const cwd = mkdtempSync(join(tmpdir(), "swarm-worker-test-"));

test("applyWorkerOutput writes file:<path> fenced blocks into the worktree", () => {
  const out = `here is the change

\`\`\`file:src/a.ts
export const a = 1;
\`\`\`

\`\`\`file:src/b.ts
export const b = 2;
\`\`\``;

  const written = applyWorkerOutput(out, cwd);
  expect(written).toEqual(["src/a.ts", "src/b.ts"]);
  expect(readFileSync(join(cwd, "src/a.ts"), "utf8")).toBe("export const a = 1;\n");
  expect(readFileSync(join(cwd, "src/b.ts"), "utf8")).toBe("export const b = 2;\n");
});

test("applyWorkerOutput rejects path traversal", () => {
  const out = "```file:../escape.ts\nbad\n```";
  const written = applyWorkerOutput(out, cwd);
  expect(written).toEqual([]);
});

test("applyWorkerOutput rejects absolute paths", () => {
  const out = "```file:/etc/passwd\nbad\n```";
  const written = applyWorkerOutput(out, cwd);
  expect(written).toEqual([]);
});

test("buildWorkerUserMessage includes seed file contents", () => {
  const msg = buildWorkerUserMessage({
    task: {
      id: "w1",
      subtaskId: "t1",
      desc: "rename foo to bar",
      fileSet: ["a.ts"],
      worktreePath: "/tmp/x"
    },
    files: [{ path: "a.ts", content: "export const foo = 1;\n" }]
  });
  expect(msg).toContain("Task: rename foo to bar");
  expect(msg).toContain("```file:a.ts");
  expect(msg).toContain("export const foo = 1;");
});

const t = (id: string, desc: string): Subtask => ({
  id, desc, complexity: "easy", fileSet: [], dependsOn: []
});

test("buildContextBrief includes goal and completed subtasks", () => {
  const brief = buildContextBrief({
    userTask: "Rename getUserData to fetchUser across the codebase",
    allSubtasks: [t("t1", "rename in api.ts"), t("t2", "write test for fetchUser"), t("t3", "update README")],
    completedIds: new Set(["t1"])
  });
  expect(brief).toContain("Rename getUserData to fetchUser");
  expect(brief).toContain("t1");
  expect(brief).toContain("rename in api.ts");
  expect(brief).toContain("COMPLETED");
  expect(brief).toContain("t2");
});

test("buildFrontierOssFeedback lists OSS-completed tasks and their files", () => {
  const feedback = buildFrontierOssFeedback({
    completedSinceLastFrontierCall: [
      { subtask: t("t2", "write test"), filesChanged: ["api.test.ts"] },
      { subtask: t("t3", "update README"), filesChanged: ["README.md"] }
    ]
  });
  expect(feedback).toContain("t2");
  expect(feedback).toContain("api.test.ts");
  expect(feedback).toContain("t3");
  expect(feedback).toContain("README.md");
});

test("buildFrontierOssFeedback returns empty string when nothing completed", () => {
  expect(buildFrontierOssFeedback({ completedSinceLastFrontierCall: [] })).toBe("");
});

// Regression: snake-game session (2026-05-12) where all 3 OSS workers
// silently failed with "apply failed: worker produced no changes". The
// worker wrote new files into the worktree correctly, but the patch-
// capture used `git diff HEAD`, which does NOT include untracked files —
// so the resulting patch was 0 bytes and the conductor treated the worker
// as failed. The fix uses `git add -A` followed by `git diff --cached HEAD`.
// This test locks in BOTH behaviours so the bug cannot reappear.
function initRepo(dir: string): void {
  spawnSync("git", ["init", "-q"], { cwd: dir });
  spawnSync("git", ["config", "user.email", "t@t"], { cwd: dir });
  spawnSync("git", ["config", "user.name", "t"], { cwd: dir });
  writeFileSync(join(dir, "README"), "hi\n");
  spawnSync("git", ["add", "."], { cwd: dir });
  spawnSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
}

test("worker diff-capture: git diff HEAD MISSES new file in new directory (the bug)", () => {
  const dir = mkdtempSync(join(tmpdir(), "swarm-diff-old-"));
  initRepo(dir);
  mkdirSync(join(dir, "snake-game"));
  writeFileSync(join(dir, "snake-game", "index.html"), "<!DOCTYPE html>\n");
  const old = spawnSync("git", ["diff", "--no-color", "HEAD"], { cwd: dir, encoding: "utf8" });
  expect(old.stdout.trim()).toBe(""); // ← this is the bug
});

test("worker diff-capture: git add -A then diff --cached HEAD captures new file (the fix)", () => {
  const dir = mkdtempSync(join(tmpdir(), "swarm-diff-new-"));
  initRepo(dir);
  mkdirSync(join(dir, "snake-game"));
  writeFileSync(join(dir, "snake-game", "index.html"), "<!DOCTYPE html>\n");
  spawnSync("git", ["add", "-A"], { cwd: dir });
  const fresh = spawnSync("git", ["diff", "--no-color", "--cached", "HEAD"], { cwd: dir, encoding: "utf8" });
  expect(fresh.stdout).toContain("snake-game/index.html");
  expect(fresh.stdout).toContain("+<!DOCTYPE html>");
});

test("buildWorkerUserMessage includes project_conventions when agentsMd is provided", () => {
  const msg = buildWorkerUserMessage({
    task: { id: "w-x", subtaskId: "x", desc: "do thing", fileSet: [], worktreePath: "/tmp/x" },
    files: [],
    agentsMd: "Use 2-space indent. Tests via bun test."
  });
  expect(msg).toContain("<project_conventions>");
  expect(msg).toContain("Use 2-space indent");
});

test("buildWorkerUserMessage includes project_memory when memory is provided", () => {
  const msg = buildWorkerUserMessage({
    task: { id: "w-x", subtaskId: "x", desc: "do thing", fileSet: [], worktreePath: "/tmp/x" },
    files: [],
    memory: "## 2026-05-13\nBuilt the snake game under games/snake/."
  });
  expect(msg).toContain("<project_memory>");
  expect(msg).toContain("Built the snake game");
});

test("buildWorkerUserMessage omits project context sections when both fields are empty", () => {
  const msg = buildWorkerUserMessage({
    task: { id: "w-x", subtaskId: "x", desc: "do thing", fileSet: [], worktreePath: "/tmp/x" },
    files: []
  });
  expect(msg).not.toContain("<project_conventions>");
  expect(msg).not.toContain("<project_memory>");
});
