import type { WorkerBackend } from "./index.ts";
import type { WorkerTask, WorkerResult, WorkerEvent } from "./types.ts";
import { WorkerModelMissingError } from "./types.ts";
import { callChatCompletions } from "./openai-compat.ts";
import { WORKER_SYSTEM, buildWorkerUserMessage, readWorkerFiles, applyWorkerOutput } from "./file-edit.ts";
import { gitRun } from "../git/wrapper.ts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export interface OllamaOptions {
  /** Default: http://localhost:11434/v1 (Ollama's OpenAI-compatible endpoint). */
  baseUrl?: string;
  /** Default model. Per design: Qwen3-Coder-7B (Q4_K_M ~5GB) for the free path. */
  model?: string;
  perCallTimeoutMs?: number;
}

const DEFAULT_BASE_URL = "http://localhost:11434/v1";
const DEFAULT_MODEL = "qwen3-coder:7b";

/**
 * Local-Ollama Worker backend. Free fallback path. Same OpenAI-compatible
 * shape as opencode-go, just pointed at localhost.
 */
export class OllamaBackend implements WorkerBackend {
  readonly name = "ollama";
  private readonly opts: Required<OllamaOptions>;

  constructor(opts: OllamaOptions = {}) {
    this.opts = {
      baseUrl: opts.baseUrl ?? DEFAULT_BASE_URL,
      model: opts.model ?? DEFAULT_MODEL,
      perCallTimeoutMs: opts.perCallTimeoutMs ?? 300_000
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

    if (onEvent) onEvent({ type: "model_locked", model: this.opts.model });
    let resp;
    try {
      resp = await callChatCompletions(
        {
          model: this.opts.model,
          messages: [
            { role: "system", content: WORKER_SYSTEM },
            { role: "user", content: userMsg }
          ],
          temperature: 0.0
        },
        {
          baseUrl: this.opts.baseUrl,
          apiKey: "ollama",
          timeoutMs: this.opts.perCallTimeoutMs,
          signal
        }
      );
    } catch (err) {
      const msg = (err as Error).message;
      if (/model.*not found|no such model/i.test(msg)) {
        throw new WorkerModelMissingError(this.opts.model);
      }
      throw err;
    }

    const content = resp.choices?.[0]?.message?.content ?? "";
    if (onEvent && content.length > 0) onEvent({ type: "progress", chunk: tail(content, 2000) });
    const written = applyWorkerOutput(content, task.worktreePath);

    const diff = await gitRun(["diff", "--no-color", "HEAD"], { cwd: task.worktreePath });
    const patchPath = join(task.worktreePath, "result.patch");
    writeFileSync(patchPath, diff.stdout);

    return {
      workerId: task.id,
      status: written.length > 0 ? "done" : "failed",
      filesChanged: written,
      patchPath,
      stdoutTail: tail(content, 1000),
      exitCode: 0,
      modelUsed: resp.model ?? this.opts.model,
      costUsd: 0,
      durationMs: Date.now() - start
    };
  }
}

function tail(s: string, n: number): string {
  return s.length <= n ? s : "..." + s.slice(-n);
}
