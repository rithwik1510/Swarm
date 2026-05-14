export interface WorkerTask {
  id: string;
  subtaskId: string;
  desc: string;
  fileSet: string[];
  worktreePath: string;
  modelHint?: string;
  /** Conductor-injected brief: overall task goal + completed-subtask list. */
  contextBrief?: string;
  /** AGENTS.md content from repo root (threaded from RepoContext). */
  agentsMd?: string;
  /** .swarm/memory.md rolling summary (threaded from RepoContext). */
  memory?: string;
}

export interface WorkerResult {
  workerId: string;
  status: "done" | "failed";
  filesChanged: string[];
  patchPath: string;
  stdoutTail: string;
  exitCode: number;
  modelUsed: string;
  costUsd: number;
  durationMs: number;
}

export class WorkerError extends Error {
  constructor(
    message: string,
    public readonly modelUsed: string | null,
    public readonly costUsd: number,
    public readonly exitCode: number | null,
    public readonly cause?: unknown
  ) {
    super(message);
    this.name = "WorkerError";
  }
}

export class WorkerPatchConflictError extends WorkerError {
  constructor(message: string, modelUsed: string | null, costUsd: number) {
    super(message, modelUsed, costUsd, null);
    this.name = "WorkerPatchConflictError";
  }
}

export class WorkerAuthFailedError extends WorkerError {
  constructor(message: string, modelUsed: string | null) {
    super(message, modelUsed, 0, null);
    this.name = "WorkerAuthFailedError";
  }
}

export class WorkerAllModelsFailedError extends WorkerError {
  constructor(message: string) {
    super(message, null, 0, null);
    this.name = "WorkerAllModelsFailedError";
  }
}

export class WorkerModelMissingError extends WorkerError {
  constructor(modelName: string) {
    super(`model '${modelName}' is not available on this backend`, modelName, 0, null);
    this.name = "WorkerModelMissingError";
  }
}

export type WorkerEvent =
  | { type: "model_locked"; model: string }
  | { type: "progress"; chunk: string };
