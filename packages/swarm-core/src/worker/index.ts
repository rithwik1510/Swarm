export {
  WorkerError,
  WorkerPatchConflictError,
  WorkerAuthFailedError,
  WorkerAllModelsFailedError,
  WorkerModelMissingError
} from "./types.ts";
export type { WorkerTask, WorkerResult } from "./types.ts";
import type { WorkerTask, WorkerResult } from "./types.ts";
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
 * Both implementations enforce the file-set the WorkerTask declares — they
 * write only inside `worktreePath` and only touch files in `task.fileSet`
 * (the Conductor already verified disjointness).
 */
export interface WorkerBackend {
  readonly name: string;
  run(task: WorkerTask, signal: AbortSignal): Promise<WorkerResult>;
}
