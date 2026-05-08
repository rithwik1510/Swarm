import {
  Conductor, openStore, applyUpdateToStore, newId, serveSwarm,
  loadConfig, preflightCheck,
  type ServeHandle, type SwarmStore, type BridgeContext, type Update
} from "@swarm/core";
import { mkdirSync } from "node:fs";
import { applyUpdateToSidebar, PendingMergeStore } from "./session.ts";

export interface StartSwarmServerOptions {
  /** Project root where swarm runs (the directory the user opened in OpenCode). */
  repoRoot: string;
  /** swarmHome for state, worktrees, sessions.db. */
  swarmHome: string;
  /** Project name recorded on session rows (e.g. git branch). */
  projectName: string;
  /** Base branch to diff against and merge into. Default: "main". */
  baseBranch?: string;
}

/**
 * Start the local OpenAI-compatible server. Returns a ServeHandle the caller
 * is responsible for stopping on plugin dispose.
 *
 * Each incoming /v1/chat/completions POST creates a fresh Conductor with the
 * adapters resolved at server-start time. The Update stream from Conductor.run()
 * is also persisted to the SwarmStore (via applyUpdateToStore) so OpenCode's
 * native session-history surface picks up swarm sessions naturally.
 */
export async function startSwarmServer(opts: StartSwarmServerOptions): Promise<ServeHandle> {
  mkdirSync(opts.swarmHome, { recursive: true });
  const store: SwarmStore = openStore({ path: `${opts.swarmHome}/sessions.db` });
  const cfg = await loadConfig(opts.swarmHome);
  const pre = await preflightCheck(cfg);
  if (!pre.ok) {
    // Preflight failed: still start the server, but make it return 503.
    // Users see a clear reason in the chat instead of a hung request.
    const handle = serveSwarm({
      port: 7777,
      runConductor: async () => {
        throw new Error(`swarm preflight: ${pre.reason}`);
      }
    });
    await handle.ready;
    return handle;
  }
  const resolved = pre.resolved;
  const baseBranch = opts.baseBranch ?? "main";

  const handle = serveSwarm({
    port: 7777,
    runConductor: async (userTask, signal) => {
      const sessionId = newId();
      const turnId = newId();
      const conductor = new Conductor({
        frontier: resolved.frontier,
        workerBackend: resolved.workerBackend,
        repoRoot: opts.repoRoot,
        swarmHome: opts.swarmHome,
        rebaseIntervalMs: 30_000
      });
      const ctx: BridgeContext = {
        sessionId,
        turnId,
        projectName: opts.projectName,
        projectPath: opts.repoRoot,
        frontierCli: resolved.frontierCli,
        workerIdToRowId: new Map(),
        workerStdouts: new Map(),
        frontierTranscript: { value: "" }
      };
      const stagingBranch = `swarm/${sessionId}/staging`;
      // Wrap Conductor.run() so each Update teess into:
      //   1. sidebar singleton signals (worker tiles)
      //   2. persist bridge (sessions.db row updates)
      //   3. pendingMerge signal on session_done (triggers DialogConfirm)
      // ...before yielding to the SSE translator → OpenCode chat UI.
      return tee(conductor.run(userTask, signal), async (u: Update) => {
        try { applyUpdateToSidebar(u); } catch {
          // sidebar update failure must not break the stream
        }
        try {
          const tagged = u.type === "session_started" ? { ...u, sessionId } :
                          u.type === "session_done"    ? { ...u, sessionId } : u;
          await applyUpdateToStore(store, tagged, ctx);
        } catch {
          // Persistence is best-effort.
        }
        if (u.type === "session_done") {
          PendingMergeStore.set({
            sessionId,
            repoRoot: opts.repoRoot,
            baseBranch,
            stagingBranch
          });
        }
      });
    }
  });

  await handle.ready;
  return handle;
}

async function* tee<T>(src: AsyncIterable<T>, side: (item: T) => Promise<void>): AsyncIterable<T> {
  for await (const item of src) {
    await side(item);
    yield item;
  }
}
