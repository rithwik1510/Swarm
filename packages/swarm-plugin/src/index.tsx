import { createSignal, createEffect } from "solid-js";
import { mkdirSync } from "node:fs";
import type { TuiPlugin, TuiPluginModule } from "@opencode-ai/plugin/tui";
import {
  openStore,
  loadConfig, preflightCheck, pruneOrphanWorktrees,
  type SwarmStore, type SwarmConfig, type PreflightResult, type ResolvedAdapters
} from "@swarm/core";
import { SwarmPane } from "./swarm-pane.tsx";
import { ProjectPicker } from "./project-picker.tsx";
import { MergeReview } from "./merge-review.tsx";
import { Replay } from "./replay.tsx";
import { PreflightBanner } from "./preflight-banner.tsx";
import { SwarmWordmark } from "./swarm-wordmark.tsx";
import { createConductorRunner, type ConductorRunner } from "./conductor-runner.ts";

const id = "swarm:opencode-plugin";

const tui: TuiPlugin = async (api) => {
  const repoRoot = api.state.path.directory;
  const swarmHome = `${api.state.path.state}/swarm`;
  // bun:sqlite's `new Database(path)` cannot create parent dirs. Ensure the
  // nested swarm-state subdir exists before openStore touches it. Also serves
  // as the swarmHome for the conductor's worktrees + the config writer.
  mkdirSync(swarmHome, { recursive: true });
  const storePath = `${swarmHome}/sessions.db`;
  const sharedStore: SwarmStore = openStore({ path: storePath });

  const cfg: SwarmConfig = await loadConfig(swarmHome);
  const [preflight, setPreflight] = createSignal<PreflightResult | null>(null);
  const [activeRunner, setActiveRunner] = createSignal<ConductorRunner | null>(null);
  const [replaySessionId, setReplaySessionId] = createSignal<string>("");

  // Run preflight at startup (and when revisiting picker).
  async function refreshPreflight(): Promise<void> {
    setPreflight(await preflightCheck(cfg));
  }
  await refreshPreflight();

  function newRunner(task: string): ConductorRunner | null {
    const p = preflight();
    if (!p || !p.ok) {
      api.ui.toast({ variant: "error", message: p ? (p as { ok: false; reason: string }).reason : "preflight not ready" });
      return null;
    }
    const resolved = (p as { ok: true; resolved: ResolvedAdapters }).resolved;
    return createConductorRunner({
      frontier: resolved.frontier,
      workerBackend: resolved.workerBackend,
      repoRoot,
      swarmHome,
      storePath,
      projectName: api.state.vcs?.branch ?? "unknown",
      frontierCli: resolved.frontierCli
    });
  }

  // Open a modal task-entry prompt. On Enter → start a session; on Esc → close
  // and stay on the picker. Uses OpenCode's native DialogPrompt — same surface
  // as packages/opencode/src/cli/cmd/tui/feature-plugins/system/plugins.tsx Install.
  function openTaskInput(): void {
    api.ui.dialog.replace(() =>
      api.ui.DialogPrompt({
        title: "Swarm — what should the swarm work on?",
        placeholder: "e.g. rename getUserData to fetchUser everywhere and update README",
        onConfirm: (raw) => {
          const task = raw.trim();
          if (task.length === 0) {
            api.ui.toast({ variant: "error", message: "Task cannot be empty" });
            return;
          }
          api.ui.dialog.clear();
          const runner = newRunner(task);
          if (!runner) return; // newRunner already toasts the preflight reason
          setActiveRunner(runner);
          runner.start(task);
          api.route.navigate("swarm-session");
        },
        onCancel: () => api.ui.dialog.clear()
      })
    );
  }

  // Replace opencode's home_logo with the SWARM wordmark. The slot is defined
  // by opencode at packages/opencode/src/cli/cmd/tui/routes/home.tsx:65 as
  // <TuiPluginRuntime.Slot name="home_logo" mode="replace">. order: 100 keeps
  // us in the same priority band as feature-plugins/home/tips.tsx.
  api.slots.register({
    order: 100,
    slots: {
      home_logo() {
        return <SwarmWordmark theme={() => api.theme.current} />;
      }
    }
  });

  api.route.register([
    {
      name: "swarm-picker",
      render() {
        // Refresh preflight whenever picker mounts.
        void refreshPreflight();
        return (
          <box flexDirection="column" width="100%" height="100%">
            <PreflightBanner preflight={preflight} theme={() => api.theme.current} />
            <ProjectPicker
              store={() => sharedStore}
              theme={() => api.theme.current}
              onSelect={(entry) => {
                if (entry.id === "") {
                  openTaskInput();
                } else {
                  setReplaySessionId(entry.id);
                  api.route.navigate("swarm-replay");
                }
              }}
            />
          </box>
        );
      }
    },
    {
      name: "swarm-session",
      render() {
        const runner = activeRunner();
        if (!runner) { api.route.navigate("swarm-picker"); return null; }
        createEffect(() => { if (runner.finished()) api.route.navigate("swarm-merge-review"); });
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
        if (!runner) { api.route.navigate("swarm-picker"); return null; }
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
    },
    {
      name: "swarm-replay",
      render() {
        return (
          <Replay
            store={() => sharedStore}
            sessionId={replaySessionId}
            theme={() => api.theme.current}
            onBack={() => api.route.navigate("swarm-picker")}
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
    },
    {
      title: "Swarm: cleanup orphaned worktrees",
      value: "swarm.cleanup",
      slash: { name: "swarm-cleanup" },
      category: "Swarm",
      async onSelect() {
        const r = await pruneOrphanWorktrees(swarmHome, sharedStore);
        api.ui.toast({
          variant: "success",
          message: `swarm cleanup: removed ${r.removed.length}, preserved ${r.preserved.length}`
        });
      }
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
