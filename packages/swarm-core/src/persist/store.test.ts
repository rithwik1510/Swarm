import { test, expect } from "bun:test";
import { openStore } from "./store.ts";
import { newId } from "../ipc/id.ts";

test("persist: in-memory session round-trip", async () => {
  const store = openStore({ path: ":memory:" });

  const sessionId = newId();
  const startedAt = Date.now();
  await store.insertSession({
    id: sessionId,
    projectName: "test-proj",
    projectPath: "/tmp/test-proj",
    startedAt,
    userTask: "rename foo to bar",
    frontierCli: "codex",
    totalCostUsd: 0
  });

  const turnId = newId();
  await store.insertTurn({
    id: turnId,
    sessionId,
    turnIndex: 0,
    startedAt,
    frontierEvents: "[]"
  });

  const workerId = newId();
  await store.insertWorker({
    id: workerId,
    turnId,
    taskText: "rename foo",
    fileSet: '["src/foo.ts"]',
    backend: "opencode_go",
    modelUsed: "kimi-k2.5",
    status: "running",
    startedAt
  });

  await store.finishWorker(workerId, startedAt + 1000, "done", 1000, 0.012, "ok\n", true);
  await store.endSession(sessionId, startedAt + 2000, 0, 0.012);

  const recent = await store.recentSessions(10);
  expect(recent.length).toBe(1);
  expect(recent[0].id).toBe(sessionId);
  expect(recent[0].endedAt).toBe(startedAt + 2000);
  expect(recent[0].totalCostUsd).toBe(0.012);

  store.close();
});
