import { createSignal, type Accessor } from "solid-js";
import type { Update } from "@swarm/core";

export interface WorkerTile {
  id: string;
  modelName: string;
  taskOneLiner: string;
  status: "queued" | "running" | "done" | "failed";
  stdoutTail: string[];
  costUsd: number;
  /** Set when this worker failed AND the frontier subsequently rescued
   * the same subtask. The sidebar uses this to annotate the failed tile
   * with "↳ rescued by frontier (sonnet)" so the cost story stays honest. */
  rescuedBy?: { cli: string; model: string };
}

export interface PendingMerge {
  sessionId: string;
  repoRoot: string;
  baseBranch: string;
  stagingBranch: string;
}

const [activeWorkers, setActiveWorkers] = createSignal<WorkerTile[]>([]);
const [running, setRunning] = createSignal<boolean>(false);
const [pendingMergeSig, setPendingMergeSig] = createSignal<PendingMerge | null>(null);

/** Public reactive accessors for the sidebar slot. */
export const SwarmSession = {
  workers: activeWorkers as Accessor<WorkerTile[]>,
  running: running as Accessor<boolean>
};

/** Pending merge signal — set by swarm-server on session_done; watched by index.tsx. */
export const PendingMergeStore = {
  current: pendingMergeSig as Accessor<PendingMerge | null>,
  set(value: PendingMerge | null): void {
    setPendingMergeSig(value);
  }
};

/**
 * Apply an Update event to the singleton. Called from the HTTP server's tee.
 *
 * v0: keeps a flat list of all workers seen during the current session, so
 * the sidebar shows what's happened recently. Cleared on session_started.
 */
export function applyUpdateToSidebar(u: Update): void {
  switch (u.type) {
    case "session_started":
      setRunning(true);
      setActiveWorkers([]);
      return;
    case "worker_spawn":
      setActiveWorkers((list) => [...list, {
        id: u.workerId,
        modelName: u.model || "auto",
        taskOneLiner: `subtask ${u.subtaskId}`,
        status: "running",
        stdoutTail: [],
        costUsd: 0
      }]);
      return;
    case "worker_model_locked":
      setActiveWorkers((list) =>
        list.map((w) => (w.id === u.workerId ? { ...w, modelName: u.model } : w))
      );
      return;
    case "worker_progress":
      setActiveWorkers((list) =>
        list.map((w) =>
          w.id === u.workerId
            ? { ...w, stdoutTail: [...w.stdoutTail, u.chunk].slice(-3) }
            : w
        )
      );
      return;
    case "worker_done":
      setActiveWorkers((list) =>
        list.map((w) =>
          w.id === u.workerId
            ? { ...w, status: "done", costUsd: u.result.costUsd }
            : w
        )
      );
      return;
    case "worker_failed":
      setActiveWorkers((list) =>
        list.map((w) => (w.id === u.workerId ? { ...w, status: "failed" } : w))
      );
      return;
    case "frontier_rescued":
      setActiveWorkers((list) =>
        list.map((w) =>
          w.id === u.rescuedWorkerId
            ? { ...w, rescuedBy: { cli: u.cli, model: u.model } }
            : w
        )
      );
      return;
    case "session_done":
      setRunning(false);
      return;
    default:
      return;
  }
}
