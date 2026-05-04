export type { Complexity, Subtask, RepoContext, Patch, FrontierEvent } from "./types.ts";
import type { Subtask, RepoContext, Patch, FrontierEvent } from "./types.ts";
export { ClaudeFrontier } from "./claude.ts";
export type { ClaudeFrontierOptions } from "./claude.ts";
export { CodexFrontier } from "./codex.ts";
export type { CodexFrontierOptions } from "./codex.ts";
export { PLANNER_SYSTEM, EXECUTOR_SYSTEM, buildPlannerUser, buildExecutorUser } from "./prompts.ts";

/**
 * The Frontier CLI adapter contract. v0 ships two implementations:
 * `codex.ts` and `claude.ts`. Each one wraps a user-installed CLI as a
 * subprocess via `@lydell/node-pty` — we never read OAuth tokens.
 *
 * Behavior under PTY (marker emission vs plan-only fallback) is decided
 * per-CLI by spike #2 / #3. The shape below tolerates both modes:
 *   - marker mode: `plan()` parses a `swarm-plan` fence; `execute()` runs
 *     one hard subtask per call.
 *   - plan-only mode: same `plan()` call; `execute()` is identical.
 * The difference is only in WHEN the planner is invoked (once per session
 * vs once per turn). The Conductor handles both.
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
  execute(subtask: Subtask, worktreePath: string, extraContext?: string): Promise<Patch>;

  /**
   * Live event stream from a running execute() call, for TUI updates.
   * Implementation may emit text chunks, tool calls, turn ends.
   */
  stream(execId: string): AsyncIterable<FrontierEvent>;

  /** Tear down any held PTY / subprocess resources. */
  close(): Promise<void>;
}
