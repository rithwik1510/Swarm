import type { Update } from "../ipc/types.ts";
import { encodeChunk, encodeDoneMarker, type ChatChunk } from "./openai-compat.ts";

export interface ConductorToSSEOptions {
  /** chatcmpl-... ID we echo in every chunk for client-side reassembly. */
  id: string;
  /** Model identifier echoed back in chunks. */
  model: string;
}

/**
 * Translate Conductor Updates into OpenAI-compatible SSE chunks.
 *
 * Visual mapping (v0 — text-shaped, no tool_call cards):
 *   plan_ready          → "Plan: 4 subtasks\n  - t1 (easy) rename...\n"
 *   worker_spawn        → "\n[Worker w1: <backend> <model>: <subtask>]\n"
 *   worker_model_locked → no output (model already shown in spawn)
 *   worker_progress     → indented chunk text "  > <chunk>"
 *   worker_done         → "[Worker w1: ✓ done in <ms>ms, $<cost>]\n"
 *   worker_failed       → "[Worker w1: ✗ FAILED — <error>]\n"
 *   frontier_msg        → raw chunk text
 *   frontier_done       → no output (frontier_msg chunks already streamed)
 *   session_done        → finish_reason=stop chunk + [DONE] marker
 *   ignored             → session_started, frontier_model_locked, staging_rebased
 */
export async function* conductorToSSE(
  updates: AsyncIterable<Update>,
  opts: ConductorToSSEOptions
): AsyncIterable<string> {
  // First chunk establishes the assistant role per OpenAI streaming spec.
  yield encodeChunk({
    id: opts.id,
    model: opts.model,
    choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }]
  });

  // Track worker metadata so we can include the locked model in the spawn header
  // (model_locked may arrive separately from spawn).
  const workerModel = new Map<string, string>();

  for await (const u of updates) {
    const text = renderUpdate(u, workerModel);
    if (text === null) continue;
    yield emitText(opts.id, opts.model, text);
  }

  // Final chunk: empty delta with finish_reason=stop, then the [DONE] marker.
  yield encodeChunk({
    id: opts.id,
    model: opts.model,
    choices: [{ index: 0, delta: {}, finish_reason: "stop" }]
  });
  yield encodeDoneMarker();
}

function renderUpdate(u: Update, workerModel: Map<string, string>): string | null {
  switch (u.type) {
    case "plan_ready": {
      if (u.plan.length === 0) return "Plan: (empty — frontier will execute directly)\n\n";
      const lines = u.plan.map((s) => `  - ${s.id} (${s.complexity}) ${s.desc}`);
      return `Plan: ${u.plan.length} subtask${u.plan.length === 1 ? "" : "s"}\n${lines.join("\n")}\n\n`;
    }
    case "worker_spawn": {
      workerModel.set(u.workerId, u.model);
      return `\n[Worker ${u.workerId}: ${u.backend} ${u.model} — ${u.subtaskId}]\n`;
    }
    case "worker_model_locked": {
      const prev = workerModel.get(u.workerId);
      workerModel.set(u.workerId, u.model);
      // If spawn already showed the right model, no need to repeat ourselves.
      if (prev === u.model) return null;
      // Otherwise — most commonly when spawn was "auto" — surface the locked model
      // so the user sees what actually got picked.
      return `[Worker ${u.workerId}: model locked to ${u.model}]\n`;
    }
    case "worker_progress":
      return indent(u.chunk);
    case "worker_done": {
      const r = u.result;
      const seconds = (r.durationMs / 1000).toFixed(1);
      return `[Worker ${u.workerId}: ✓ done in ${seconds}s, $${r.costUsd.toFixed(3)}]\n`;
    }
    case "worker_failed":
      return `[Worker ${u.workerId}: ✗ FAILED — ${u.error}]\n`;
    case "frontier_msg":
      return u.chunk;
    default:
      return null;
  }
}

function indent(s: string): string {
  return s
    .split("\n")
    .map((line, i, arr) => (i === arr.length - 1 && line === "" ? "" : `  > ${line}`))
    .join("\n");
}

function emitText(id: string, model: string, text: string): string {
  const chunk: ChatChunk = {
    id,
    model,
    choices: [{ index: 0, delta: { content: text }, finish_reason: null }]
  };
  return encodeChunk(chunk);
}
