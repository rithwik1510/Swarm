import { createSignal, createEffect } from "solid-js";
import type { TuiPlugin, TuiPluginModule } from "@opencode-ai/plugin/tui";
import {
  openStore,
  type FrontierCLI, type WorkerBackend, type Subtask, type Patch, type FrontierEvent,
  type WorkerTask, type WorkerResult, type SwarmStore
} from "@swarm/core";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { execSync } from "node:child_process";
import { SwarmPane } from "./swarm-pane.tsx";
import { ProjectPicker } from "./project-picker.tsx";
import { MergeReview } from "./merge-review.tsx";
import { createConductorRunner, type ConductorRunner } from "./conductor-runner.ts";

const id = "swarm:opencode-plugin";

const tui: TuiPlugin = async (api) => {
  const stubFrontier: FrontierCLI = {
    plan: async (_userTask: string, _ctx: unknown): Promise<Subtask[]> => [
      { id: "t1", desc: "rename in api.ts", complexity: "easy", fileSet: ["src/api.ts"], dependsOn: [] }
    ],
    execute: async (s: Subtask, wp: string, _ctx?: string, onEvent?: (e: { type: "model_locked"; cli: string; model: string }) => void): Promise<Patch> => {
      if (onEvent) onEvent({ type: "model_locked", cli: "claude", model: "sonnet" });
      const p = join(wp, "result.patch");
      writeFileSync(p, "");
      return { patchPath: p, filesChanged: [], costUsd: 0 };
    },
    stream: async function* (_execId: string): AsyncIterable<FrontierEvent> { yield { type: "turn_end" }; },
    close: async () => {}
  };

  const stubWorker: WorkerBackend = {
    name: "stub",
    async run(task: WorkerTask, _signal: AbortSignal, onEvent?: (e: { type: "model_locked"; model: string }) => void): Promise<WorkerResult> {
      if (onEvent) onEvent({ type: "model_locked", model: "kimi-k2.5" });
      const file = join(task.worktreePath, `${task.subtaskId}.txt`);
      writeFileSync(file, `worked\n`);
      execSync("git add .", { cwd: task.worktreePath });
      const diff = execSync("git diff --cached --no-color", { cwd: task.worktreePath }).toString();
      const p = join(task.worktreePath, "result.patch");
      writeFileSync(p, diff);
      return {
        workerId: task.id, status: "done", filesChanged: [`${task.subtaskId}.txt`],
        patchPath: p, stdoutTail: "ok", exitCode: 0, modelUsed: "kimi-k2.5", costUsd: 0.001, durationMs: 5
      };
    }
  };

  const repoRoot = api.state.path.directory;
  const swarmHome = `${api.state.path.state}/swarm`;
  const storePath = `${swarmHome}/sessions.db`;
  const sharedStore: SwarmStore = openStore({ path: storePath });

  const [activeRunner, setActiveRunner] = createSignal<ConductorRunner | null>(null);

  function newRunner(): ConductorRunner {
    return createConductorRunner({
      frontier: stubFrontier,
      workerBackend: stubWorker,
      repoRoot,
      swarmHome,
      storePath,
      projectName: api.state.vcs?.branch ?? "unknown",
      frontierCli: "claude"
    });
  }

  api.route.register([
    {
      name: "swarm-picker",
      render() {
        return (
          <ProjectPicker
            store={() => sharedStore}
            theme={() => api.theme.current}
            onSelect={(entry) => {
              if (entry.id === "") {
                const runner = newRunner();
                setActiveRunner(runner);
                runner.start("Run a Swarm task in this project");
                api.route.navigate("swarm-session");
              } else {
                api.ui.toast({ variant: "info", message: `Replay not implemented in v0.` });
              }
            }}
          />
        );
      }
    },
    {
      name: "swarm-session",
      render() {
        const runner = activeRunner();
        if (!runner) {
          api.route.navigate("swarm-picker");
          return null;
        }
        createEffect(() => {
          if (runner.finished()) api.route.navigate("swarm-merge-review");
        });
        return (
          <SwarmPane
            userTask={runner.userTask}
            frontierLabel={runner.frontierLabel}
            workerBackendName={runner.workerBackendName}
            frontierTranscript={runner.frontierTranscript}
            workers={runner.workers}
            costFrontierUsd={runner.costFrontierUsd}
            costWorkersUsd={runner.costWorkersUsd}
            costSavedVsAllFrontier={runner.costSavedVsAllFrontier}
            theme={() => api.theme.current}
          />
        );
      }
    },
    {
      name: "swarm-merge-review",
      render() {
        const runner = activeRunner();
        if (!runner) {
          api.route.navigate("swarm-picker");
          return null;
        }
        return (
          <MergeReview
            repoRoot={() => repoRoot}
            stagingBranch={() => runner.stagingBranch}
            baseBranch={() => api.state.vcs?.branch ?? "main"}
            theme={() => api.theme.current}
            onResolved={async (outcome, reason) => {
              if (outcome === "approved") api.ui.toast({ variant: "success", message: "Merged into branch." });
              else if (outcome === "rejected") api.ui.toast({ variant: "info", message: "Merge rejected." });
              else api.ui.toast({ variant: "error", message: `Conflict: ${reason}` });
              await runner.dispose();
              setActiveRunner(null);
              api.route.navigate("swarm-picker");
            }}
          />
        );
      }
    }
  ]);

  api.command.register(() => [
    {
      title: "Swarm",
      value: "swarm.open",
      slash: { name: "swarm" },
      category: "Swarm",
      onSelect() { api.route.navigate("swarm-picker"); }
    }
  ]);

  api.lifecycle.onDispose(async () => {
    const r = activeRunner();
    if (r) await r.dispose();
    sharedStore.close();
  });
};

const plugin: TuiPluginModule & { id: string } = { id, tui };
export default plugin;
