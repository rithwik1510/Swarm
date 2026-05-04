export {
  WorkerError,
  WorkerPatchConflictError,
  WorkerAuthFailedError,
  WorkerAllModelsFailedError,
  WorkerModelMissingError
} from "./types.ts";
export type { WorkerTask, WorkerResult, WorkerEvent } from "./types.ts";
import type { WorkerTask, WorkerResult, WorkerEvent } from "./types.ts";
export { OpenCodeGoBackend } from "./opencode-go.ts";
export type { OpenCodeGoOptions } from "./opencode-go.ts";
export { OllamaBackend } from "./ollama.ts";
export type { OllamaOptions } from "./ollama.ts";
export { WORKER_SYSTEM } from "./file-edit.ts";

/**
 * The Worker backend contract. v0 ships two implementations:
 *   - `opencodeGo.ts` — primary, hits the OpenCode Go HTTP API.
 *   - `ollama.ts`     — free fallback, hits localhost:11434.
 *
 * The optional `onEvent` callback lets the backend announce internal
 * milestones (currently: which model it locked in) so the Conductor can
 * surface them as Update events without polling.
 */
export interface WorkerBackend {
  readonly name: string;
  run(task: WorkerTask, signal: AbortSignal, onEvent?: (e: WorkerEvent) => void): Promise<WorkerResult>;
}
