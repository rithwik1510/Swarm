export type { Complexity, Subtask, RepoContext, Patch, FrontierEvent, FrontierExecEvent } from "./types.ts";
import type { Subtask, RepoContext, Patch, FrontierEvent, FrontierExecEvent } from "./types.ts";
export { ClaudeFrontier } from "./claude.ts";
export type { ClaudeFrontierOptions } from "./claude.ts";
export { CodexFrontier } from "./codex.ts";
export type { CodexFrontierOptions } from "./codex.ts";
export { PLANNER_SYSTEM, EXECUTOR_SYSTEM, buildPlannerUser, buildExecutorUser } from "./prompts.ts";

/**
 * The Frontier CLI adapter contract. v0 ships two implementations:
 * `codex.ts` and `claude.ts`. Each one wraps a user-installed CLI as a
 * subprocess via Bun.spawn pipe mode — we never read OAuth tokens.
 *
 * The optional `onEvent` callback on `execute()` lets the adapter announce
 * internal milestones (currently: which model it locked in) so the Conductor
 * can surface them as Update events without polling.
 */
export interface FrontierCLI {
  /**
   * Planner role. One-shot; producer of structured subtasks. Does NOT
   * execute any subtask. Costs 1-3k tokens on a $20 frontier sub.
   */
  plan(userTask: string, repoCtx: RepoContext): Promise<Subtask[]>;

  /**
   * Executor role. Runs ONE hard or extra-hard subtask autonomously in
   * the given worktree. Returns the produced patch.
   */
  execute(
    subtask: Subtask,
    worktreePath: string,
    extraContext?: string,
    onEvent?: (e: FrontierExecEvent) => void
  ): Promise<Patch>;

  /**
   * Live event stream from a running execute() call, for TUI updates.
   * Implementation may emit text chunks, tool calls, turn ends.
   */
  stream(execId: string): AsyncIterable<FrontierEvent>;

  /** Tear down any held PTY / subprocess resources. */
  close(): Promise<void>;
}
