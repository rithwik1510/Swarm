import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
