import {
  Conductor, openStore, applyUpdateToStore, newId,
  type FrontierCLI, type WorkerBackend, type Update, type BridgeContext
} from "@swarm/core";
import { createSwarmSession, type SwarmSession } from "./session.ts";

export interface ConductorRunnerConfig {
  frontier: FrontierCLI;
  workerBackend: WorkerBackend;
  repoRoot: string;
  swarmHome: string;
  /** Path to the SQLite db. Default: `<swarmHome>/sessions.db` */
  storePath?: string;
  /** Project name for the session row. */
  projectName: string;
  /** "claude" | "codex" — recorded on the session row. */
  frontierCli: string;
}

export interface ConductorRunner extends SwarmSession {
  /** Start running the user task; returns immediately (runs async in background). */
  start: (userTask: string) => void;
  /** Abort an in-flight session and clean up. Idempotent. */
  dispose: () => Promise<void>;
  /** The session id chosen at construction time (also used by the bridge). */
  readonly sessionId: string;
  /** The staging branch name the Conductor will use — `swarm/<sessionId>/staging`. */
  readonly stagingBranch: string;
}

export function createConductorRunner(cfg: ConductorRunnerConfig): ConductorRunner {
  const session = createSwarmSession();
  const store = openStore({ path: cfg.storePath ?? `${cfg.swarmHome}/sessions.db` });
  const sessionId = newId();
  const turnId = newId();
  const ctx: BridgeContext = {
    sessionId,
    turnId,
    projectName: cfg.projectName,
    projectPath: cfg.repoRoot,
    frontierCli: cfg.frontierCli,
    workerIdToRowId: new Map(),
    workerStdouts: new Map(),
    frontierTranscript: { value: "" }
  };
  const stagingBranch = `swarm/${sessionId}/staging`;

  const conductor = new Conductor({
    frontier: cfg.frontier,
    workerBackend: cfg.workerBackend,
    repoRoot: cfg.repoRoot,
    swarmHome: cfg.swarmHome,
    rebaseIntervalMs: 30_000
  });
  const ac = new AbortController();
  let started = false;
  let disposed = false;

  function start(userTask: string): void {
    if (started) return;
    started = true;
    void (async () => {
      for await (const u of conductor.run(userTask, ac.signal)) {
        const tagged = retagSessionId(u, sessionId);
        try {
          await applyUpdateToStore(store, tagged, ctx);
        } catch {
          // Persistence is best-effort in v0; UI still drives off the events.
        }
        if (u.type === "worker_progress") {
          session.appendWorkerProgress(u.workerId, u.chunk);
        } else if (u.type === "frontier_msg") {
          session.appendFrontierMsg(u.chunk);
        }
        session.applyUpdate(tagged);

        // Honest-best-effort estimate (per CEO plan D8 + design doc § Frontier
        // Cost Telemetry): every $1 of OSS worker spend replaces ~$4 of frontier
        // spend on the same tokens. Precise per-model mapping is v0.1.
        if (u.type === "worker_done") {
          session.setCostSavedVsAllFrontier(session.costWorkersUsd() * 4);
        }
      }
    })();
  }

  async function dispose(): Promise<void> {
    if (disposed) return;
    disposed = true;
    ac.abort();
    await new Promise<void>((r) => setTimeout(r, 50));
    try { store.close(); } catch {}
  }

  return {
    ...session,
    start,
    dispose,
    sessionId,
    stagingBranch
  };
}

/**
 * The Conductor generates its own session id internally; we want to use OUR
 * sessionId for the persistence row. Override the id on session_started
 * and session_done so the bridge writes the correct row.
 */
function retagSessionId(u: Update, sessionId: string): Update {
  if (u.type === "session_started") return { ...u, sessionId };
  if (u.type === "session_done") return { ...u, sessionId };
  return u;
}
