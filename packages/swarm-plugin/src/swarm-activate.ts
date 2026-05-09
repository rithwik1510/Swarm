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
  //
  // local.model.set() silently rejects (with a tiny "model not valid" warning
  // toast) when the swarm provider is not in OpenCode's sync.data.provider —
  // i.e., when OpenCode's server didn't pick up the swarm provider entry from
  // ~/.config/swarm/opencode.json on boot. To avoid that confusing dead-end
  // we read back the current model after set and toast a loud diagnostic if
  // the swap didn't take.
  const before = api.model.current();
  api.model.set({ providerID: SWARM_PROVIDER_ID, modelID: CONDUCTOR_MODEL_ID });
  const after = api.model.current();
  const switched =
    after?.providerID === SWARM_PROVIDER_ID && after?.modelID === CONDUCTOR_MODEL_ID;

  if (!switched) {
    api.ui.dialog.replace(() =>
      api.ui.DialogConfirm({
        title: "Swarm activation failed",
        message:
          `The swarm provider isn't registered with OpenCode's server.\n\n` +
          `What you saw in /models: ${before ? `${before.providerID}/${before.modelID}` : "(none)"} → tried to switch to ${SWARM_PROVIDER_ID}/${CONDUCTOR_MODEL_ID}, still ${after ? `${after.providerID}/${after.modelID}` : "(none)"}.\n\n` +
          `Fix: fully exit swarm (Ctrl+C in the bun dev terminal), then ` +
          `'rm ~/.config/swarm/opencode.json' and 'bun dev' again. The plugin re-writes the config on boot — but OpenCode only reads providers ONCE at startup, so the file must exist BEFORE OpenCode boots.\n\n` +
          `Or open /models and check whether 'Claude CLI' / 'swarm' appear under the swarm provider. If they don't, the provider isn't loaded.`,
        onConfirm() { api.ui.dialog.clear(); },
        onCancel() { api.ui.dialog.clear(); }
      })
    );
    return;
  }

  api.ui.toast({
    variant: "success",
    message: "Swarm activated. Your next prompt will run frontier + workers. /swarm-exit to switch back."
  });
}
