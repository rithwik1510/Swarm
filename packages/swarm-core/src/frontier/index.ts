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
/**
 * Result of a plan() call. The planner can return EITHER a list of subtasks
 * (the user asked for code work) OR a direct conversational response (the
 * user asked a non-coding question like "hi" or "what model are you"). The
 * planner decides at runtime — the caller doesn't know in advance.
 *
 * Returning both in one shape avoids the previous design where the planner
 * threw on non-coding inputs because the result didn't contain a swarm-plan
 * fence, AND avoided a wasted second claude call when the answer was already
 * present in the planner's output.
 */
export interface PlanResult {
  /** Structured subtasks for orchestration. Empty for chat-only responses. */
  subtasks: Subtask[];
  /**
   * If non-empty, the planner answered the user directly instead of producing
   * subtasks. The Conductor streams this as a frontier_msg and skips
   * orchestration. Mutually informative with subtasks: typically one is
   * populated and the other is empty/undefined, but both empty is valid (the
   * planner gave neither — caller should fall back to a chat path).
   */
  directResponse?: string;
}

export interface FrontierCLI {
  /**
   * Planner role. One-shot. Returns subtasks if the user asked for code
   * changes, OR a direct conversational response if the user asked a
   * non-coding question. Costs 1-3k tokens on a $20 frontier sub.
   */
  plan(userTask: string, repoCtx: RepoContext): Promise<PlanResult>;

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
