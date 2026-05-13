import type { Subtask, RepoContext, Patch, FrontierEvent, FrontierExecEvent } from "./types.ts";
import type { FrontierCLI, PlanResult } from "./index.ts";
import { runProc, extractFencedJson } from "../proc/index.ts";
import { PLANNER_SYSTEM, buildPlannerUser } from "./prompts.ts";
import { gitRun } from "../git/wrapper.ts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { commitWorktreeChanges } from "./claude.ts";

export interface CodexFrontierOptions {
  /** Codex model. Default: undefined → user's CLI config picks. */
  model?: string;
  plannerTimeoutMs?: number;
  executorTimeoutMs?: number;
  bin?: string;
}

/**
 * FrontierCLI implementation backed by the OpenAI Codex CLI in non-interactive
 * exec mode. Spike #2 is pending CLI upgrade — flag set below is the verified
 * shape from `codex exec --help`; will be re-validated once the user upgrades.
 *
 *   plan/execute(): codex exec --dangerously-bypass-approvals-and-sandbox <prompt>
 *
 * Codex does NOT support claude's --system-prompt / --output-format flags.
 * We embed the planner instruction at the head of the prompt and rely on
 * prose-stripping (extract the swarm-plan fence regardless of surrounding text).
 */
export class CodexFrontier implements FrontierCLI {
  private readonly opts: Required<CodexFrontierOptions>;

  constructor(opts: CodexFrontierOptions = {}) {
    this.opts = {
      model: opts.model ?? "",
      plannerTimeoutMs: opts.plannerTimeoutMs ?? 120_000,
      executorTimeoutMs: opts.executorTimeoutMs ?? 600_000,
      bin: opts.bin ?? "codex"
    };
  }

  private modelArgs(): string[] {
    return this.opts.model ? ["-m", this.opts.model] : [];
  }

  async plan(userTask: string, repoCtx: RepoContext): Promise<PlanResult> {
    const projectContext: string[] = [];
    if (repoCtx.agentsMd && repoCtx.agentsMd.length > 0) {
      projectContext.push("## Project conventions (from AGENTS.md)\n\n" + repoCtx.agentsMd);
    }
    if (repoCtx.memory && repoCtx.memory.length > 0) {
      projectContext.push("## Project memory (rolling session summary)\n\n" + repoCtx.memory);
    }
    const systemPrompt = projectContext.length > 0
      ? projectContext.join("\n\n") + "\n\n---\n\n" + PLANNER_SYSTEM
      : PLANNER_SYSTEM;

    const prompt = `${systemPrompt}\n\n${buildPlannerUser({ userTask, repoTree: repoCtx.tree })}`;

    const result = await runProc({
      cmd: this.opts.bin,
      args: ["exec", "--dangerously-bypass-approvals-and-sandbox", ...this.modelArgs(), prompt],
      cwd: repoCtx.rootPath,
      timeoutMs: this.opts.plannerTimeoutMs
    });

    if (result.exitCode !== 0) {
      throw new Error(
        `codex planner exited ${result.exitCode}` +
          (result.timedOut ? " (timeout)" : "") +
          `: ${tail(result.fullStdout, 400)}`
      );
    }

    // Mirror claude.ts: if the planner emitted a swarm-plan fence, parse it
    // as subtasks; otherwise treat the prose response as a direct answer.
    const blocks = extractFencedJson(result.fullStdout, "swarm-plan");
    const first = blocks[0];
    if (Array.isArray(first)) {
      return { subtasks: first as Subtask[] };
    }
    return { subtasks: [], directResponse: result.fullStdout };
  }

  async execute(
    subtask: Subtask,
    worktreePath: string,
    extraContext?: string,
    onEvent?: (e: FrontierExecEvent) => void
  ): Promise<Patch> {
    if (onEvent) onEvent({ type: "model_locked", cli: "codex", model: this.opts.model || "default" });

    const basePrompt = `Apply the following subtask in the current working directory. Make the file edits directly.

Subtask: ${subtask.desc}

Files in scope: ${subtask.fileSet.join(", ")}

When the change is complete, print [DONE] on its own line.`;
    const prompt = extraContext ? `${extraContext}\n\n${basePrompt}` : basePrompt;

    const result = await runProc({
      cmd: this.opts.bin,
      args: ["exec", "--dangerously-bypass-approvals-and-sandbox", ...this.modelArgs(), prompt],
      cwd: worktreePath,
      timeoutMs: this.opts.executorTimeoutMs,
      onData: (clean) => {
        if (onEvent && clean.length > 0) onEvent({ type: "progress", chunk: clean });
      }
    });

    if (result.exitCode !== 0) {
      throw new Error(
        `codex executor exited ${result.exitCode}` +
          (result.timedOut ? " (timeout)" : "") +
          `: ${tail(result.fullStdout, 400)}`
      );
    }

    await commitWorktreeChanges(worktreePath, `frontier: ${subtask.id} ${subtask.desc.slice(0, 60)}`);

    const diff = await gitRun(["diff", "--no-color", "HEAD"], { cwd: worktreePath });
    const patchPath = join(worktreePath, "result.patch");
    writeFileSync(patchPath, diff.stdout);

    const status = await gitRun(["diff", "--name-only", "HEAD"], { cwd: worktreePath });
    const filesChanged = status.stdout.split(/\r?\n/).map((s) => s.trim()).filter((s) => s.length > 0);

    // codex doesn't emit cost telemetry on stdout in exec mode; report 0
    // (matches design D8 "honest fallback if cost not visible from CLI").
    return { patchPath, filesChanged, costUsd: 0 };
  }

  async *stream(_execId: string): AsyncIterable<FrontierEvent> {
    yield { type: "turn_end" };
  }

  async close(): Promise<void> {}
}

function tail(s: string, n: number): string {
  return s.length <= n ? s : "..." + s.slice(-n);
}
