import type { WorkerBackend } from "./index.ts";
import type { WorkerTask, WorkerResult, WorkerEvent } from "./types.ts";
import { WorkerAuthFailedError, WorkerAllModelsFailedError, WorkerError } from "./types.ts";
import { callChatCompletions } from "./openai-compat.ts";
import { WORKER_SYSTEM, buildWorkerUserMessage, readWorkerFiles, applyWorkerOutput } from "./file-edit.ts";
import { gitRun } from "../git/wrapper.ts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export interface OpenCodeGoOptions {
  apiKey: string;
  /** Pinned by spike #4. Default is the most likely v0 endpoint; verify and update. */
  baseUrl?: string;
  /** Tried in order; first successful model is used. Update from spike #4 fixtures. */
  modelPriority?: string[];
  perCallTimeoutMs?: number;
}

const DEFAULT_BASE_URL = "https://opencode.ai/zen/v1";
const DEFAULT_MODEL_PRIORITY = ["minimax-m2.7-free", "kimi-k2.5", "glm-5"];

/**
 * Worker backend hitting the OpenCode Go gateway via OpenAI-compatible HTTP.
 *
 * Per design D-failover and the spike #4 "model_priority" config: try each
 * model in order, fall back on transient errors. 401/403 surfaces as
 * WorkerAuthFailedError so the Conductor can fall back to ollama for the
 * rest of the session.
 */
export class OpenCodeGoBackend implements WorkerBackend {
  readonly name = "opencode_go";
  private readonly opts: Required<OpenCodeGoOptions>;

  constructor(opts: OpenCodeGoOptions) {
    this.opts = {
      apiKey: opts.apiKey,
      baseUrl: opts.baseUrl ?? DEFAULT_BASE_URL,
      modelPriority: opts.modelPriority ?? DEFAULT_MODEL_PRIORITY,
      perCallTimeoutMs: opts.perCallTimeoutMs ?? 180_000
    };
  }

  async run(task: WorkerTask, signal: AbortSignal, onEvent?: (e: WorkerEvent) => void): Promise<WorkerResult> {
    const start = Date.now();
    const seedFiles = readWorkerFiles(task);
    const userMsg = buildWorkerUserMessage({
      task,
      files: seedFiles,
      contextBrief: task.contextBrief,
      agentsMd: task.agentsMd,
      memory: task.memory
    });

    const errors: string[] = [];
    for (const model of this.opts.modelPriority) {
      if (signal.aborted) break;
      try {
        const resp = await callChatCompletions(
          {
            model,
            messages: [
              { role: "system", content: WORKER_SYSTEM },
              { role: "user", content: userMsg }
            ],
            temperature: 0.0
          },
          {
            baseUrl: this.opts.baseUrl,
            apiKey: this.opts.apiKey,
            timeoutMs: this.opts.perCallTimeoutMs,
            signal
          }
        );

        if (onEvent) onEvent({ type: "model_locked", model: resp.model ?? model });
        const content = resp.choices?.[0]?.message?.content ?? "";
        if (onEvent && content.length > 0) onEvent({ type: "progress", chunk: tail(content, 2000) });
        const written = applyWorkerOutput(content, task.worktreePath);

        // `git diff HEAD` excludes untracked files — a worker creating a new
        // file in a new directory would produce a 0-byte patch and the
        // conductor would treat the task as failed. Stage everything first so
        // newly created files become visible, then diff --cached. See
        // regression tests in worker/file-edit.test.ts.
        await gitRun(["add", "-A"], { cwd: task.worktreePath });
        const diff = await gitRun(["diff", "--no-color", "--cached", "HEAD"], { cwd: task.worktreePath });
        const patchPath = join(task.worktreePath, "result.patch");
        writeFileSync(patchPath, diff.stdout);

        return {
          workerId: task.id,
          status: written.length > 0 ? "done" : "failed",
          filesChanged: written,
          patchPath,
          stdoutTail: tail(content, 1000),
          exitCode: 0,
          modelUsed: resp.model ?? model,
          costUsd: 0,
          durationMs: Date.now() - start
        };
      } catch (err) {
        const msg = (err as Error).message;
        errors.push(`${model}: ${msg}`);
        if (/HTTP 401|HTTP 403/.test(msg)) {
          throw new WorkerAuthFailedError(`OpenCode Go auth failed: ${msg}`, model);
        }
        // try next model
      }
    }

    throw new WorkerAllModelsFailedError(`all models failed: ${errors.join(" | ")}`);
  }
}

function tail(s: string, n: number): string {
  return s.length <= n ? s : "..." + s.slice(-n);
}
