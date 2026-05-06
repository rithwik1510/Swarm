import { createSignal, type Accessor } from "solid-js";
import type { Update } from "@swarm/core";
import type { WorkerTileData } from "./swarm-pane.tsx";

export interface SwarmSession {
  userTask: Accessor<string>;
  frontierTranscript: Accessor<string[]>;
  workers: Accessor<WorkerTileData[]>;
  costFrontierUsd: Accessor<number>;
  costWorkersUsd: Accessor<number>;
  costSavedVsAllFrontier: Accessor<number>;
  /** "claude (sonnet)" or empty string before frontier_model_locked arrives. */
  frontierLabel: Accessor<string>;
  /** "opencode_go" / "ollama" / "stub" — set on first worker_spawn. */
  workerBackendName: Accessor<string>;
  /** Set true on session_done; the runner uses this to trigger merge-review. */
  finished: Accessor<boolean>;
  setCostSavedVsAllFrontier: (n: number) => void;
  applyUpdate: (u: Update) => void;
  appendFrontierMsg: (chunk: string) => void;
  appendWorkerProgress: (workerId: string, chunk: string) => void;
}

export function createSwarmSession(): SwarmSession {
  const [userTask, setUserTask] = createSignal<string>("");
  const [frontierTranscript, setFrontierTranscript] = createSignal<string[]>([]);
  const [workers, setWorkers] = createSignal<WorkerTileData[]>([]);
  const [costFrontierUsd, setCostFrontierUsd] = createSignal(0);
  const [costWorkersUsd, setCostWorkersUsd] = createSignal(0);
  const [costSavedVsAllFrontier, setCostSavedVsAllFrontier] = createSignal(0);
  const [frontierLabel, setFrontierLabel] = createSignal<string>("");
  const [workerBackendName, setWorkerBackendName] = createSignal<string>("");
  const [finished, setFinished] = createSignal<boolean>(false);

  function applyUpdate(u: Update): void {
    switch (u.type) {
      case "session_started":
        setUserTask(u.userTask);
        return;
      case "frontier_msg":
        setFrontierTranscript((t) => [...t, u.chunk]);
        return;
      case "frontier_model_locked":
        setFrontierLabel(`${u.cli} (${u.model})`);
        return;
      case "worker_spawn":
        setWorkerBackendName(u.backend);
        setWorkers((w) => [
          ...w,
          {
            id: u.workerId,
            modelName: u.model || "auto",
            taskOneLiner: `subtask ${u.subtaskId}`,
            status: "running",
            stdoutTail: []
          }
        ]);
        return;
      case "worker_model_locked":
        setWorkers((w) =>
          w.map((tile) => (tile.id === u.workerId ? { ...tile, modelName: u.model } : tile))
        );
        return;
      case "worker_progress":
        setWorkers((w) =>
          w.map((tile) =>
            tile.id === u.workerId
              ? { ...tile, stdoutTail: [...tile.stdoutTail, u.chunk].slice(-6) }
              : tile
          )
        );
        return;
      case "worker_done":
        setWorkers((w) =>
          w.map((tile) => (tile.id === u.workerId ? { ...tile, status: "done" } : tile))
        );
        setCostWorkersUsd((c) => c + (u.result.costUsd ?? 0));
        return;
      case "worker_failed":
        setWorkers((w) =>
          w.map((tile) => (tile.id === u.workerId ? { ...tile, status: "failed" } : tile))
        );
        return;
      case "frontier_done":
        return;
      case "session_done":
        setFinished(true);
        return;
      default:
        return;
    }
  }

  function appendFrontierMsg(chunk: string): void {
    setFrontierTranscript((t) => [...t, chunk]);
  }

  function appendWorkerProgress(workerId: string, chunk: string): void {
    setWorkers((w) =>
      w.map((tile) =>
        tile.id === workerId
          ? { ...tile, stdoutTail: [...tile.stdoutTail, chunk].slice(-6) }
          : tile
      )
    );
  }

  return {
    userTask, frontierTranscript, workers,
    costFrontierUsd, costWorkersUsd, costSavedVsAllFrontier,
    frontierLabel, workerBackendName, finished,
    setCostSavedVsAllFrontier, applyUpdate,
    appendFrontierMsg, appendWorkerProgress
  };
}
