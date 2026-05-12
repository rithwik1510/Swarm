import { test, expect } from "bun:test";
import { openStore } from "./store.ts";
import { applyUpdateToStore, type BridgeContext } from "./bridge.ts";
import { newId } from "../ipc/id.ts";
import type { Update } from "../ipc/types.ts";

function freshContext(overrides: Partial<BridgeContext> = {}): BridgeContext {
  return {
    sessionId: newId(),
    turnId: newId(),
    projectName: "test-proj",
    projectPath: "/tmp/test",
    frontierCli: "claude",
    workerIdToRowId: new Map(),
    workerStdouts: new Map(),
    frontierTranscript: { value: "" },
    ...overrides
  };
}

test("bridge: session_started inserts a session row", async () => {
  const store = openStore({ path: ":memory:" });
  const ctx = freshContext();
  await applyUpdateToStore(store, { type: "session_started", sessionId: ctx.sessionId, userTask: "rename foo" }, ctx);
  const recent = await store.recentSessions(10);
  expect(recent.length).toBe(1);
  expect(recent[0].id).toBe(ctx.sessionId);
  expect(recent[0].userTask).toBe("rename foo");
  expect(recent[0].frontierCli).toBe("claude");
  store.close();
});

test("bridge: plan_ready inserts a turn row", async () => {
  const store = openStore({ path: ":memory:" });
  const ctx = freshContext();
  await applyUpdateToStore(store, { type: "session_started", sessionId: ctx.sessionId, userTask: "x" }, ctx);
  await applyUpdateToStore(store, { type: "plan_ready", plan: [
    { id: "t1", desc: "first", complexity: "easy", fileSet: ["a"], dependsOn: [] }
  ]}, ctx);
  const rows = store.db.all("SELECT id, session_id, turn_index FROM turns") as Array<{ id: string; session_id: string; turn_index: number }>;
  expect(rows.length).toBe(1);
  expect(rows[0].session_id).toBe(ctx.sessionId);
  expect(rows[0].turn_index).toBe(0);
  store.close();
});

test("bridge: worker_spawn inserts a worker row with model='auto'", async () => {
  const store = openStore({ path: ":memory:" });
  const ctx = freshContext();
  await applyUpdateToStore(store, { type: "session_started", sessionId: ctx.sessionId, userTask: "x" }, ctx);
  await applyUpdateToStore(store, { type: "plan_ready", plan: [] }, ctx);
  await applyUpdateToStore(store, { type: "worker_spawn", workerId: "w-t1", subtaskId: "t1", backend: "stub", model: "auto" }, ctx);
  const rows = store.db.all("SELECT id, model_used, status FROM workers") as Array<{ id: string; model_used: string; status: string }>;
  expect(rows.length).toBe(1);
  expect(rows[0].model_used).toBe("auto");
  expect(rows[0].status).toBe("running");
  expect(ctx.workerIdToRowId.get("w-t1")).toBe(rows[0].id);
  store.close();
});

test("bridge: worker_model_locked updates the worker's model_used", async () => {
  const store = openStore({ path: ":memory:" });
  const ctx = freshContext();
  await applyUpdateToStore(store, { type: "session_started", sessionId: ctx.sessionId, userTask: "x" }, ctx);
  await applyUpdateToStore(store, { type: "plan_ready", plan: [] }, ctx);
  await applyUpdateToStore(store, { type: "worker_spawn", workerId: "w-t1", subtaskId: "t1", backend: "opencode_go", model: "auto" }, ctx);
  await applyUpdateToStore(store, { type: "worker_model_locked", workerId: "w-t1", backend: "opencode_go", model: "kimi-k2.5" }, ctx);
  const rows = store.db.all("SELECT model_used FROM workers") as Array<{ model_used: string }>;
  expect(rows[0].model_used).toBe("kimi-k2.5");
  store.close();
});

test("bridge: worker_done finishes the worker row with status, cost, patch_applied", async () => {
  const store = openStore({ path: ":memory:" });
  const ctx = freshContext();
  await applyUpdateToStore(store, { type: "session_started", sessionId: ctx.sessionId, userTask: "x" }, ctx);
  await applyUpdateToStore(store, { type: "plan_ready", plan: [] }, ctx);
  await applyUpdateToStore(store, { type: "worker_spawn", workerId: "w-t1", subtaskId: "t1", backend: "stub", model: "auto" }, ctx);
  const result = { workerId: "w-t1", status: "done" as const, filesChanged: ["a"], patchPath: "/tmp/p", stdoutTail: "ok", exitCode: 0, modelUsed: "stub", costUsd: 0.01, durationMs: 100 };
  await applyUpdateToStore(store, { type: "worker_done", workerId: "w-t1", result }, ctx);
  const rows = store.db.all("SELECT status, cost_usd, patch_applied FROM workers") as Array<{ status: string; cost_usd: number; patch_applied: number }>;
  expect(rows[0].status).toBe("done");
  expect(rows[0].cost_usd).toBe(0.01);
  expect(rows[0].patch_applied).toBe(1);
  store.close();
});

test("bridge: session_done updates ended_at and total_cost_usd", async () => {
  const store = openStore({ path: ":memory:" });
  const ctx = freshContext();
  await applyUpdateToStore(store, { type: "session_started", sessionId: ctx.sessionId, userTask: "x" }, ctx);
  await applyUpdateToStore(store, { type: "session_done", sessionId: ctx.sessionId, totalCostUsd: 0.42 }, ctx);
  const recent = await store.recentSessions(10);
  expect(recent[0].endedAt).not.toBeNull();
  expect(recent[0].totalCostUsd).toBe(0.42);
  store.close();
});

test("bridge: ignores unrelated event types without throwing", async () => {
  const store = openStore({ path: ":memory:" });
  const ctx = freshContext();
  await applyUpdateToStore(store, { type: "session_started", sessionId: ctx.sessionId, userTask: "x" }, ctx);
  await applyUpdateToStore(store, { type: "staging_rebased" }, ctx);
  await applyUpdateToStore(store, { type: "frontier_msg", chunk: "..." }, ctx);
  await applyUpdateToStore(store, { type: "worker_progress", workerId: "x", chunk: "..." }, ctx);
  store.close();
});

test("bridge: worker_progress accumulates into workerStdouts; drained on worker_done", async () => {
  const store = openStore({ path: ":memory:" });
  const ctx = freshContext();
  await applyUpdateToStore(store, { type: "session_started", sessionId: ctx.sessionId, userTask: "t" }, ctx);
  await applyUpdateToStore(store, { type: "plan_ready", plan: [{ id:"t1", desc:"x", complexity:"easy", fileSet:[], dependsOn:[] }] }, ctx);
  await applyUpdateToStore(store, { type: "worker_spawn", workerId: "w1", subtaskId: "t1", backend: "stub", model: "auto" }, ctx);
  await applyUpdateToStore(store, { type: "worker_progress", workerId: "w1", chunk: "hello " }, ctx);
  await applyUpdateToStore(store, { type: "worker_progress", workerId: "w1", chunk: "world" }, ctx);
  expect(ctx.workerStdouts.get("w1")).toBe("hello world");
  await applyUpdateToStore(store, {
    type: "worker_done", workerId: "w1",
    result: { workerId: "w1", status: "done", filesChanged: [], patchPath: "", stdoutTail: "", exitCode: 0, modelUsed: "stub", costUsd: 0.001, durationMs: 5 }
  }, ctx);
  expect(ctx.workerStdouts.has("w1")).toBe(false);
  store.close();
});

test("bridge: frontier_msg accumulates into frontierTranscript", async () => {
  const store = openStore({ path: ":memory:" });
  const ctx = freshContext();
  await applyUpdateToStore(store, { type: "session_started", sessionId: ctx.sessionId, userTask: "t" }, ctx);
  await applyUpdateToStore(store, { type: "frontier_msg", chunk: "thinking...\n" }, ctx);
  await applyUpdateToStore(store, { type: "frontier_msg", chunk: "done.\n" }, ctx);
  expect(ctx.frontierTranscript.value).toBe("thinking...\ndone.\n");
  store.close();
});

test("bridge: frontier_failed inserts a row into session_errors", async () => {
  const store = openStore({ path: ":memory:" });
  const ctx = freshContext();
  await applyUpdateToStore(store, { type: "session_started", sessionId: ctx.sessionId, userTask: "x" }, ctx);
  await applyUpdateToStore(store, { type: "plan_ready", plan: [] }, ctx);
  await applyUpdateToStore(store, {
    type: "frontier_failed",
    subtaskId: "game-logic",
    error: "claude hit max_turns(8/8) before completing"
  }, ctx);
  const rows = await store.getSessionErrors(ctx.sessionId);
  expect(rows.length).toBe(1);
  expect(rows[0].source).toBe("frontier_executor");
  expect(rows[0].subtaskId).toBe("game-logic");
  expect(rows[0].message).toContain("max_turns");
  store.close();
});
