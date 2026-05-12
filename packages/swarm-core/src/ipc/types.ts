/**
 * Update events emitted by the Conductor's `run()` async iterable. The TUI
 * plugin and headless `examples/embed/main.ts` consumer both subscribe here.
 */
export type Update =
  | { type: "session_started"; sessionId: string; userTask: string }
  | { type: "plan_ready"; plan: import("../frontier/types.ts").Subtask[] }
  | { type: "worker_spawn"; workerId: string; subtaskId: string; backend: string; model: string }
  | { type: "worker_model_locked"; workerId: string; backend: string; model: string }
  | { type: "worker_progress"; workerId: string; chunk: string }
  | { type: "worker_done"; workerId: string; result: import("../worker/types.ts").WorkerResult }
  | { type: "worker_failed"; workerId: string; error: string }
  | { type: "frontier_msg"; chunk: string }
  | { type: "frontier_model_locked"; subtaskId: string; cli: string; model: string }
  | { type: "frontier_done"; subtaskId: string; patchPath: string }
  | { type: "staging_rebased" }
  | {
      /** Emitted when a subtask whose worker previously failed was then
       * successfully completed by the frontier executor. Lets the sidebar
       * link a "✗ failed worker" tile to its eventual "→ rescued by claude"
       * outcome so users see the real cost story, not a misleading red mark. */
      type: "frontier_rescued";
      subtaskId: string;
      rescuedWorkerId: string;
      cli: string;
      model: string;
    }
  | {
      /** Emitted when the frontier executor throws on a subtask (worker
       * failed AND frontier rescue also failed). Persisted to session_errors
       * so post-mortems can see WHY a session ended with partial completion,
       * instead of the error being silently lost as it was before. */
      type: "frontier_failed";
      subtaskId: string;
      error: string;
    }
  | {
      type: "session_done";
      sessionId: string;
      totalCostUsd: number;
      /** Subtask IDs that landed a patch (either via worker or frontier). */
      completedSubtaskIds: string[];
      /** Subtask IDs the conductor gave up on (worker failed AND frontier failed/never reached). */
      failedSubtaskIds: string[];
    };
