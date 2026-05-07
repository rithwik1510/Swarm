import { test, expect } from "bun:test";
import { conductorToSSE } from "./conductor-stream.ts";
import type { Update } from "../ipc/types.ts";

async function* fixedUpdates(): AsyncIterable<Update> {
  yield { type: "session_started", sessionId: "s1", userTask: "rename foo to bar" };
  yield { type: "plan_ready", plan: [
    { id: "t1", desc: "rename in api.ts", complexity: "easy", fileSet: ["api.ts"], dependsOn: [] }
  ]};
  yield { type: "worker_spawn", workerId: "w1", subtaskId: "t1", backend: "ollama", model: "auto" };
  yield { type: "worker_model_locked", workerId: "w1", backend: "ollama", model: "qwen3-coder:7b" };
  yield { type: "worker_progress", workerId: "w1", chunk: "renaming...\n" };
  yield { type: "worker_done", workerId: "w1", result: {
    workerId: "w1", status: "done", filesChanged: ["api.ts"], patchPath: "/tmp/p",
    stdoutTail: "ok", exitCode: 0, modelUsed: "qwen3-coder:7b", costUsd: 0.001, durationMs: 1234
  }};
  yield { type: "frontier_msg", chunk: "Reviewed the changes. Looks good.\n" };
  yield { type: "session_done", sessionId: "s1", totalCostUsd: 0.001 };
}

test("conductorToSSE: first chunk includes role=assistant", async () => {
  const chunks: string[] = [];
  for await (const c of conductorToSSE(fixedUpdates(), { id: "chatcmpl-test", model: "swarm/conductor" })) {
    chunks.push(c);
  }
  expect(chunks.length).toBeGreaterThan(0);
  const firstBody = JSON.parse(chunks[0].slice("data: ".length, -2));
  expect(firstBody.choices[0].delta.role).toBe("assistant");
});

test("conductorToSSE: includes plan summary text", async () => {
  const all: string = (await collect(conductorToSSE(fixedUpdates(), { id: "x", model: "y" }))).join("");
  expect(all).toContain("rename in api.ts");
  expect(all).toContain("easy");
});

test("conductorToSSE: includes worker spawn header with model name", async () => {
  const all = (await collect(conductorToSSE(fixedUpdates(), { id: "x", model: "y" }))).join("");
  expect(all).toContain("Worker w1");
  expect(all).toContain("qwen3-coder:7b");
});

test("conductorToSSE: includes worker progress chunks", async () => {
  const all = (await collect(conductorToSSE(fixedUpdates(), { id: "x", model: "y" }))).join("");
  expect(all).toContain("renaming");
});

test("conductorToSSE: includes worker done footer with cost + duration", async () => {
  const all = (await collect(conductorToSSE(fixedUpdates(), { id: "x", model: "y" }))).join("");
  expect(all).toMatch(/done.*1\.2.*\$0\.001/);
});

test("conductorToSSE: includes frontier_msg text", async () => {
  const all = (await collect(conductorToSSE(fixedUpdates(), { id: "x", model: "y" }))).join("");
  expect(all).toContain("Reviewed the changes");
});

test("conductorToSSE: ends with finish_reason=stop chunk and [DONE] marker", async () => {
  const chunks = await collect(conductorToSSE(fixedUpdates(), { id: "x", model: "y" }));
  const last = chunks[chunks.length - 1];
  expect(last).toBe("data: [DONE]\n\n");
  const secondLast = chunks[chunks.length - 2];
  const body = JSON.parse(secondLast.slice("data: ".length, -2));
  expect(body.choices[0].finish_reason).toBe("stop");
});

test("conductorToSSE: worker_failed renders as ✗ FAILED footer", async () => {
  async function* withFail(): AsyncIterable<Update> {
    yield { type: "session_started", sessionId: "s1", userTask: "x" };
    yield { type: "worker_spawn", workerId: "w1", subtaskId: "t1", backend: "ollama", model: "auto" };
    yield { type: "worker_failed", workerId: "w1", error: "model not found" };
    yield { type: "session_done", sessionId: "s1", totalCostUsd: 0 };
  }
  const all = (await collect(conductorToSSE(withFail(), { id: "x", model: "y" }))).join("");
  expect(all).toContain("FAILED");
  expect(all).toContain("model not found");
});

async function collect<T>(iter: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iter) out.push(item);
  return out;
}
