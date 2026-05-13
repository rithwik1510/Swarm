import type { Subtask, RepoContext, Patch, FrontierEvent, FrontierExecEvent } from "./types.ts";
import type { FrontierCLI, PlanResult } from "./index.ts";
import { runProc, extractLastJsonObject, extractFencedJson } from "../proc/index.ts";
import { PLANNER_SYSTEM, EXECUTOR_SYSTEM, buildPlannerUser } from "./prompts.ts";
import { gitRun } from "../git/wrapper.ts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export interface ClaudeFrontierOptions {
  /** Claude model to use. Per CLAUDE.md: default to "sonnet" for cost. */
  model?: string;
  /** Per-call timeout for plan() — default 120s. */
  plannerTimeoutMs?: number;
  /** Per-call timeout for execute() — default 600s (hard subtasks can be slow). */
  executorTimeoutMs?: number;
  /** Override the `claude` binary name / path. */
  bin?: string;
}

/**
 * FrontierCLI implementation backed by the Claude Code CLI in pipe mode.
 *
 * Flag set verified by spike #3 (findings/03-claude.md):
 *   plan(): --max-turns 1 --output-format json --system-prompt <SYS> -p <USER>
 *   execute(): --permission-mode acceptEdits --max-turns 8 --output-format json
 *              --system-prompt <SYS> -p <USER>
 */
export class ClaudeFrontier implements FrontierCLI {
  private readonly opts: Required<ClaudeFrontierOptions>;

  constructor(opts: ClaudeFrontierOptions = {}) {
    this.opts = {
      model: opts.model ?? "sonnet",
      plannerTimeoutMs: opts.plannerTimeoutMs ?? 120_000,
      executorTimeoutMs: opts.executorTimeoutMs ?? 600_000,
      bin: opts.bin ?? "claude"
    };
  }

  async plan(userTask: string, repoCtx: RepoContext): Promise<PlanResult> {
    const userPrompt = buildPlannerUser({ userTask, repoTree: repoCtx.tree });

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

    const result = await runProc({
      cmd: this.opts.bin,
      args: [
        "--model", this.opts.model,
        "--max-turns", "1",
        "--output-format", "json",
        "--system-prompt", systemPrompt,
        // Disable all tools in planner mode. Without this, when the user
        // task implies file lookup ("check where it is", "find existing
        // files"), claude tries to use Bash/Read which gets denied in pipe
        // mode, and the resulting denied tool-call BURNS THE 1 TURN.
        // Result: 'Reached maximum number of turns (1)' error with no plan.
        // The repo tree is already provided in PLANNER_USER, which is all
        // the planner needs.
        "--tools", "",
        "-p", userPrompt
      ],
      cwd: repoCtx.rootPath,
      timeoutMs: this.opts.plannerTimeoutMs
    });

    if (result.exitCode !== 0) {
      throw new Error(
        `claude planner exited ${result.exitCode}` +
          (result.timedOut ? " (timeout)" : "") +
          `: ${summarizeStreamJsonFailure(result.fullStdout)}`
      );
    }

    const envelope = extractLastJsonObject(result.fullStdout);
    if (!envelope || typeof envelope !== "object") {
      throw new Error(`claude planner: no JSON envelope on stdout: ${tail(result.fullStdout, 400)}`);
    }
    const env = envelope as Record<string, unknown>;
    if (env.is_error === true) {
      throw new Error(`claude planner returned is_error=true: ${String(env.result)}`);
    }
    const resultText = typeof env.result === "string" ? env.result : "";

    // If the planner produced a swarm-plan fence, parse it as subtasks.
    // Otherwise — the user asked a non-coding question and claude answered
    // conversationally — return the answer as directResponse so the
    // Conductor can stream it back without a second claude call.
    const blocks = extractFencedJson(resultText, "swarm-plan");
    const first = blocks[0];
    if (Array.isArray(first)) {
      return { subtasks: first as Subtask[] };
    }
    return { subtasks: [], directResponse: resultText };
  }

  async execute(
    subtask: Subtask,
    worktreePath: string,
    extraContext?: string,
    onEvent?: (e: FrontierExecEvent) => void
  ): Promise<Patch> {
    if (onEvent) onEvent({ type: "model_locked", cli: "claude", model: this.opts.model });

    const baseInstruction = `Apply the following subtask in the current working directory. Make the file edits directly. Do not ask for confirmation.

Subtask: ${subtask.desc}

Files in scope: ${subtask.fileSet.join(", ")}

When the change is complete, print [DONE] on its own line.`;
    const instruction = extraContext ? `${extraContext}\n\n${baseInstruction}` : baseInstruction;

    // Use stream-json so we can parse incremental events and forward ONLY
    // the assistant's natural-language text fragments to the user. The
    // previous --output-format=json dumped claude's entire envelope
    // (cache stats, modelUsage, permission_denials with full tool inputs
    // including any HTML/code claude tried to write directly) byte-by-byte
    // into the chat via the onData hook — a wall of raw JSON.
    let lineBuf = "";
    const onJsonLine = (line: string) => {
      if (!line) return;
      try {
        const obj = JSON.parse(line);
        if (obj.type === "assistant" && obj.message?.content) {
          for (const part of obj.message.content) {
            if (part.type === "text" && typeof part.text === "string" && onEvent) {
              onEvent({ type: "progress", chunk: part.text });
            }
          }
        }
      } catch {
        // skip malformed json lines
      }
    };
    const result = await runProc({
      cmd: this.opts.bin,
      args: [
        "--model", this.opts.model,
        "--permission-mode", "acceptEdits",
        "--max-turns", "8",
        "--output-format", "stream-json",
        "--print",
        "--verbose",  // stream-json requires --verbose
        "--system-prompt", EXECUTOR_SYSTEM,
        "-p", instruction
      ],
      cwd: worktreePath,
      timeoutMs: this.opts.executorTimeoutMs,
      onData: (clean) => {
        // Buffer until newline; parse line-at-a-time. claude emits one
        // top-level JSON object per line in stream-json mode.
        lineBuf += clean;
        let idx;
        while ((idx = lineBuf.indexOf("\n")) >= 0) {
          const line = lineBuf.slice(0, idx).trim();
          lineBuf = lineBuf.slice(idx + 1);
          onJsonLine(line);
        }
      }
    });
    // Drain any trailing partial line.
    if (lineBuf.trim()) onJsonLine(lineBuf.trim());

    if (result.exitCode !== 0) {
      throw new Error(
        `claude executor exited ${result.exitCode}` +
          (result.timedOut ? " (timeout)" : "") +
          `: ${summarizeStreamJsonFailure(result.fullStdout)}`
      );
    }

    // Commit so rebaseStagingOnFrontier can pick this up.
    await commitWorktreeChanges(worktreePath, `frontier: ${subtask.id} ${subtask.desc.slice(0, 60)}`);

    const envelope = extractLastJsonObject(result.fullStdout);
    const costUsd =
      envelope && typeof envelope === "object" && typeof (envelope as Record<string, unknown>).total_cost_usd === "number"
        ? ((envelope as Record<string, unknown>).total_cost_usd as number)
        : 0;

    // Capture patch from worktree via git diff. Worker writes are inside
    // the worktree (a separate git worktree managed by the Conductor).
    const diff = await gitRun(["diff", "--no-color", "HEAD"], { cwd: worktreePath });
    const patchPath = join(worktreePath, "result.patch");
    writeFileSync(patchPath, diff.stdout);

    const status = await gitRun(["diff", "--name-only", "HEAD"], { cwd: worktreePath });
    const filesChanged = status.stdout.split(/\r?\n/).map((s) => s.trim()).filter((s) => s.length > 0);

    return { patchPath, filesChanged, costUsd };
  }

  async *stream(_execId: string): AsyncIterable<FrontierEvent> {
    // v0: synchronous execute()/plan() are the entry points; live streaming
    // events arrive via per-chunk onData hook on runProc, which the
    // Conductor wires to its own Update emitter directly. This stub keeps
    // the interface surface stable for v0.1 streaming work.
    yield { type: "turn_end" };
  }

  async close(): Promise<void> {
    // No persistent resources — each plan/execute spawns a fresh subprocess.
  }
}

/**
 * Commit any uncommitted changes in `worktreePath` so that
 * `rebaseStagingOnFrontier` can pick them up. No-op on clean tree.
 *
 * Exported for testing — production callers use it through `execute()`.
 */
export async function commitWorktreeChanges(worktreePath: string, message: string): Promise<void> {
  await gitRun(["add", "-A"], { cwd: worktreePath });
  const status = await gitRun(["diff", "--cached", "--name-only"], { cwd: worktreePath });
  if (status.stdout.trim().length === 0) return; // nothing to commit
  await gitRun(["commit", "-m", message], { cwd: worktreePath });
}

function tail(s: string, n: number): string {
  return s.length <= n ? s : "..." + s.slice(-n);
}

/**
 * Extract a human-friendly failure reason from claude's stream-json stdout.
 * Looks for the last `result` event (which carries the terminal state) and
 * pulls out the meaningful fields. Falls back to a short text tail if no
 * structured event is found.
 *
 * Without this, executor failures dumped 400 chars of escaped JSON metadata
 * (cache stats, modelUsage, full tool inputs) into the chat — visible in the
 * snake-game test where a max-turns failure produced a wall of unreadable
 * \\n-encoded HTML and JSON fields.
 */
function summarizeStreamJsonFailure(stdout: string): string {
  // Walk lines from the end backward, parse first valid {result, error_x}
  // that has a terminal state.
  const lines = stdout.trim().split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line.startsWith("{") || !line.endsWith("}")) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (obj.type !== "result") continue;
    const reason = typeof obj.terminal_reason === "string" ? obj.terminal_reason : null;
    const errors = typeof obj.errors === "string" ? obj.errors : null;
    const subtype = typeof obj.subtype === "string" ? obj.subtype : null;
    const numTurns = typeof obj.num_turns === "number" ? obj.num_turns : null;

    if (reason === "max_turns") {
      return `claude hit max_turns (${numTurns ?? "?"}/8) before completing. Try a smaller subtask, or split the work.`;
    }
    if (errors) return errors.slice(0, 200);
    if (subtype && subtype !== "success") return `terminated: ${subtype}${reason ? ` (${reason})` : ""}`;
    if (reason) return `terminated: ${reason}`;
  }
  // No structured terminal event — fall back to the old tail behavior, but
  // shorter and with newlines normalized so it doesn't blow up the chat.
  const t = tail(stdout, 200).replace(/\s+/g, " ").trim();
  return t || "(no output)";
}
