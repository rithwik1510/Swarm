import { newId } from "../ipc/id.ts";
import type { Update } from "../ipc/types.ts";
import type { SwarmStore } from "./store.ts";

export interface BridgeContext {
  /** ULID for the session row. Caller generates this once per session. */
  sessionId: string;
  /** ULID for the (currently single) turn row. v0 uses one turn per session. */
  turnId: string;
  /** Project metadata recorded on the session row. */
  projectName: string;
  projectPath: string;
  /** "claude" | "codex" — the frontier CLI in use. */
  frontierCli: string;
  /** Maps Conductor's per-session workerId (e.g. "w-t1") to the persist row id. */
  workerIdToRowId: Map<string, string>;
}

/**
 * Translate one Update event into the appropriate SwarmStore call.
 * Side-effects only — returns void. Caller decides how to handle errors.
 *
 * Coverage map:
 *   session_started        → store.insertSession
 *   plan_ready             → store.insertTurn (turnIndex 0)
 *   worker_spawn           → store.insertWorker (model="auto" placeholder)
 *   worker_model_locked    → store.lockWorkerModel
 *   worker_done            → store.finishWorker (status: "done", patch_applied: true)
 *   worker_failed          → store.finishWorker (status: "failed", patch_applied: false)
 *   session_done           → store.endSession
 *
 * Ignored (no-op): worker_progress, frontier_msg, frontier_done,
 * frontier_model_locked, staging_rebased. These don't have a persist
 * target in v0.
 */
export async function applyUpdateToStore(
  store: SwarmStore,
  u: Update,
  ctx: BridgeContext
): Promise<void> {
  const now = Date.now();
  switch (u.type) {
    case "session_started":
      await store.insertSession({
        id: ctx.sessionId,
        projectName: ctx.projectName,
        projectPath: ctx.projectPath,
        startedAt: now,
        userTask: u.userTask,
        frontierCli: ctx.frontierCli,
        totalCostUsd: 0
      });
      return;
    case "plan_ready":
      await store.insertTurn({
        id: ctx.turnId,
        sessionId: ctx.sessionId,
        turnIndex: 0,
        startedAt: now,
        frontierEvents: JSON.stringify(u.plan)
      });
      return;
    case "worker_spawn": {
      const rowId = newId();
      ctx.workerIdToRowId.set(u.workerId, rowId);
      await store.insertWorker({
        id: rowId,
        turnId: ctx.turnId,
        taskText: u.subtaskId,
        fileSet: "[]",
        backend: u.backend,
        modelUsed: u.model,
        status: "running",
        startedAt: now
      });
      return;
    }
    case "worker_model_locked": {
      const rowId = ctx.workerIdToRowId.get(u.workerId);
      if (rowId) await store.lockWorkerModel(rowId, u.model);
      return;
    }
    case "worker_done": {
      const rowId = ctx.workerIdToRowId.get(u.workerId);
      if (rowId) {
        await store.finishWorker(rowId, now, "done", u.result.durationMs, u.result.costUsd, u.result.stdoutTail, true);
      }
      return;
    }
    case "worker_failed": {
      const rowId = ctx.workerIdToRowId.get(u.workerId);
      if (rowId) {
        await store.finishWorker(rowId, now, "failed", 0, 0, u.error.slice(0, 1000), false);
      }
      return;
    }
    case "session_done":
      await store.endSession(ctx.sessionId, now, null, u.totalCostUsd);
      return;
    default:
      return;
  }
}
