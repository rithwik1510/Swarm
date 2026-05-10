import type { TuiPluginApi } from "@opencode-ai/plugin/tui";
import { loadConfig, saveConfig, type SwarmConfig } from "@swarm/core";

export interface ShowConfigDialogArgs {
  api: TuiPluginApi;
  swarmHome: string;
  /** Called once the user has finished picking (or cancelled). */
  onDone?: (saved: SwarmConfig | null) => void;
}

type FrontierChoice = "claude" | "codex" | "auto";
type WorkerChoice = "opencode_go" | "ollama" | "auto";

const FRONTIER_OPTIONS: ReadonlyArray<{ value: FrontierChoice; title: string; description: string }> = [
  { value: "auto",   title: "Auto",       description: "Prefer claude if installed; fall back to codex." },
  { value: "claude", title: "Claude CLI", description: "Use the claude CLI as the planner. Reads ~/.claude/ auth." },
  { value: "codex",  title: "Codex CLI",  description: "Use the codex CLI as the planner. Reads $CODEX_HOME." }
];

const WORKER_OPTIONS: ReadonlyArray<{ value: WorkerChoice; title: string; description: string }> = [
  { value: "auto",        title: "Auto",        description: "OpenCode Go if OPENCODE_GO_API_KEY is set, else local Ollama." },
  { value: "opencode_go", title: "OpenCode Go", description: "Cloud worker pool ($10/mo flat). Needs OPENCODE_GO_API_KEY." },
  { value: "ollama",      title: "Ollama",      description: "Local worker on http://localhost:11434. Needs ollama running." }
];

/**
 * Two-step picker: frontier model, then worker backend. Persists to
 * ~/.config/swarm/config.json. The user invokes this via /swarm-config.
 *
 * Implementation notes:
 *  - Uses api.ui.dialog.replace for each step so the back-stack stays clean.
 *  - On cancel at any step, no config is written and onDone(null) fires.
 *  - On final confirm, the merged config is written and onDone(savedCfg) fires.
 */
export async function showSwarmConfigDialog(args: ShowConfigDialogArgs): Promise<void> {
  const { api, swarmHome, onDone } = args;
  const current = await loadConfig(swarmHome);

  // Step 1: pick frontier
  api.ui.dialog.replace(() =>
    api.ui.DialogSelect<FrontierChoice>({
      title: "Swarm — frontier (planner)",
      placeholder: "Pick the model that plans tasks",
      current: current.frontier.cli,
      options: FRONTIER_OPTIONS.map((o) => ({
        title: o.title,
        value: o.value,
        description: o.description,
        category: "Frontier"
      })),
      onSelect(option) {
        if (!option) {
          api.ui.dialog.clear();
          onDone?.(null);
          return;
        }
        const frontierChoice = option.value;
        // Step 2: pick worker
        api.ui.dialog.replace(() =>
          api.ui.DialogSelect<WorkerChoice>({
            title: "Swarm — worker (executor)",
            placeholder: "Pick the model that runs subtasks",
            current: current.workers.defaultBackend,
            options: WORKER_OPTIONS.map((o) => ({
              title: o.title,
              value: o.value,
              description: o.description,
              category: "Worker"
            })),
            async onSelect(workerOpt) {
              if (!workerOpt) {
                api.ui.dialog.clear();
                onDone?.(null);
                return;
              }
              const next: SwarmConfig = {
                frontier: { ...current.frontier, cli: frontierChoice },
                workers: { ...current.workers, defaultBackend: workerOpt.value }
              };
              await saveConfig(swarmHome, next);
              api.ui.dialog.clear();
              api.ui.toast({
                variant: "success",
                message: `Swarm config saved: frontier=${frontierChoice}, worker=${workerOpt.value}.`
              });
              onDone?.(next);
            }
          })
        );
      }
    })
  );
}
