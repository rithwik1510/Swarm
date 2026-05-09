import type { TuiPluginApi } from "@opencode-ai/plugin/tui";
import { loadConfig } from "@swarm/core";
import { workerReady } from "./worker-preflight.ts";

const SWARM_PROVIDER_ID = "swarm";
const CONDUCTOR_MODEL_ID = "conductor";

export interface ActivateArgs {
  api: TuiPluginApi;
  swarmHome: string;
}

export async function activateSwarm(args: ActivateArgs): Promise<void> {
  const { api, swarmHome } = args;

  const cfg = await loadConfig(swarmHome);
  const ready = await workerReady({ cfg });

  if (!ready.ok) {
    api.ui.dialog.replace(() =>
      api.ui.DialogConfirm({
        title: "Swarm needs a worker model",
        message:
          ready.suggested === "opencode-go"
            ? `No worker backend is configured.\n\nReason: ${ready.reason}\n\nThe quickest fix is OpenCode Go ($10/mo). Set OPENCODE_GO_API_KEY in your environment, then run /swarm again.\n\nOr cancel and use Ollama (free, local).`
            : `No worker backend is configured.\n\nReason: ${ready.reason}\n\nInstall Ollama and pull qwen3-coder:7b, then run /swarm again.`,
        onConfirm() {
          api.ui.dialog.clear();
        },
        onCancel() {
          api.ui.dialog.clear();
        }
      })
    );
    return;
  }

  // Worker is ready — switch the active model. The bottom-right badge will
  // re-render reading "swarm" (the display name we set in opencode.json).
  api.model.set({ providerID: SWARM_PROVIDER_ID, modelID: CONDUCTOR_MODEL_ID });
  api.ui.toast({
    variant: "success",
    message: "Swarm activated. Your next prompt will run frontier + workers. /swarm-exit to switch back."
  });
}
