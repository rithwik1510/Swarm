// Public API surface for @swarm/core.
// Anything not re-exported here is internal and not part of the contract.

export { Conductor } from "./conductor/index.ts";
export type { ConductorConfig } from "./conductor/index.ts";

export type { FrontierCLI, PlanResult, Subtask, RepoContext, Patch, FrontierEvent, Complexity } from "./frontier/index.ts";
export { ClaudeFrontier, CodexFrontier, PLANNER_SYSTEM, EXECUTOR_SYSTEM } from "./frontier/index.ts";
export type { ClaudeFrontierOptions, CodexFrontierOptions } from "./frontier/index.ts";

export type { WorkerBackend, WorkerTask, WorkerResult } from "./worker/index.ts";
export {
  WorkerError,
  WorkerPatchConflictError,
  WorkerAuthFailedError,
  WorkerAllModelsFailedError,
  WorkerModelMissingError,
  OpenCodeGoBackend,
  OllamaBackend,
  WORKER_SYSTEM
} from "./worker/index.ts";
export type { OpenCodeGoOptions, OllamaOptions } from "./worker/index.ts";

export { Router } from "./router/index.ts";
export type { Destination } from "./router/index.ts";

export type { Update } from "./ipc/index.ts";
export { newId } from "./ipc/index.ts";

export { openStore } from "./persist/index.ts";
export type { SwarmStore, OpenStoreOptions, Session, Turn, WorkerRow } from "./persist/index.ts";

export { GitApplyMutex, gitRun, gitSerial } from "./git/index.ts";
export type { GitRunOptions, GitRunResult } from "./git/index.ts";

export { applyUpdateToStore } from "./persist/bridge.ts";
export type { BridgeContext } from "./persist/bridge.ts";

export { stagingDiff, mergeStagingIntoBranch } from "./conductor/merge.ts";
export type { DiffOpts, MergeOpts, MergeResult } from "./conductor/merge.ts";

export { buildRepoContext } from "./conductor/repo-context.ts";

export { applyWorkerPatch } from "./conductor/staging.ts";
export type { ApplyOpts, ApplyResult } from "./conductor/staging.ts";

export { loadAgentsMd, AGENTS_MD_MAX_BYTES } from "./context/agents-md.ts";
export { loadMemory, appendMemory, MEMORY_MAX_BYTES } from "./context/memory.ts";

export { loadConfig, saveConfig, defaultConfig } from "./adapters/config.ts";
export type { SwarmConfig } from "./adapters/config.ts";

export { resolveAdapters, ResolveError } from "./adapters/resolve.ts";
export type { ResolveEnv, ResolvedAdapters } from "./adapters/resolve.ts";

export { preflightCheck } from "./adapters/preflight.ts";
export type { PreflightResult, PreflightOk, PreflightFail } from "./adapters/preflight.ts";

export { pruneOrphanWorktrees } from "./adapters/cleanup.ts";
export type { CleanupResult } from "./adapters/cleanup.ts";

export { serveSwarm } from "./server/serve.ts";
export type { ServeHandle, ServeSwarmOptions } from "./server/serve.ts";
export { conductorToSSE } from "./server/conductor-stream.ts";
export type { ConductorToSSEOptions } from "./server/conductor-stream.ts";
export { encodeChunk, encodeDoneMarker, parseChatRequest } from "./server/openai-compat.ts";
export type { ChatChunk, ChatChunkChoice, ChatRequest, ChatMessage, ChatMode } from "./server/openai-compat.ts";
export { relayClaudeToSSE } from "./server/claude-relay.ts";
export type { RelayOptions } from "./server/claude-relay.ts";
