import type { TuiPluginApi } from "@opencode-ai/plugin/tui";
import { loadConfig } from "@swarm/core";
import { workerReady } from "./worker-preflight.ts";
import { showSwarmConfigDialog } from "./swarm-config-dialog.tsx";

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
    // Offer one-click jump into /swarm-config so the user can switch the
    // worker backend without leaving the TUI. Confirm = open the picker;
    // Cancel = bail and let the user fix it manually.
    api.ui.dialog.replace(() =>
      api.ui.DialogConfirm({
        title: "Swarm worker not reachable",
        message:
          `${ready.reason}\n\n` +
          `Press Enter to open /swarm-config and switch backend, or Esc to cancel.`,
        onConfirm() {
          api.ui.dialog.clear();
          showSwarmConfigDialog({
            api,
            swarmHome,
            onDone(saved) {
              if (saved) {
                // Re-run activation now that the user has updated the config.
                void activateSwarm({ api, swarmHome });
              }
            }
          });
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
    // Dump what OpenCode actually has so we can see WHY the swap was rejected.
    const providers = api.state.provider;
    const swarmProvider = providers.find((p) => p.id === SWARM_PROVIDER_ID);
    const lines: string[] = [];
    lines.push(`Tried: switch ${before ? `${before.providerID}/${before.modelID}` : "(none)"} → ${SWARM_PROVIDER_ID}/${CONDUCTOR_MODEL_ID}`);
    lines.push(`Result: still ${after ? `${after.providerID}/${after.modelID}` : "(none)"}`);
    lines.push("");
    if (!swarmProvider) {
      lines.push(`OpenCode's loaded providers do not include 'swarm'.`);
      lines.push(`Loaded: ${providers.map((p) => p.id).join(", ") || "(none)"}`);
      lines.push("");
      lines.push(`Fix: Ctrl+C the bun dev terminal, run \`rm ~/.config/swarm/opencode.json\`, run \`bun install\` once, then \`bun dev\` again. The plugin re-writes the config on first boot but OpenCode only reads providers ONCE at startup.`);
    } else {
      const knownModels = Object.keys(swarmProvider.models ?? {});
      lines.push(`The 'swarm' provider IS loaded but model '${CONDUCTOR_MODEL_ID}' is missing.`);
      lines.push(`Known swarm models: ${knownModels.join(", ") || "(none)"}`);
      lines.push("");
      lines.push(`Fix: \`rm ~/.config/swarm/opencode.json\`, then restart bun dev so the plugin re-writes the config with the correct model list.`);
    }
    api.ui.dialog.replace(() =>
      api.ui.DialogConfirm({
        title: "Swarm activation failed",
        message: lines.join("\n"),
        onConfirm() { api.ui.dialog.clear(); },
        onCancel() { api.ui.dialog.clear(); }
      })
    );
    return;
  }

  api.ui.toast({
    variant: "success",
    message: "Swarm activated. /swarm-exit to switch back.",
    duration: 4_000
  });
  // Scroll keybindings aren't surfaced anywhere obvious in the OpenCode help
  // bar, and a swarm run produces 100s of lines of streamed planner +
  // executor output that overflow the chat viewport — without scroll the
  // user can't review what claude actually wrote. Toast the keys once on
  // activation so they're discoverable.
  api.ui.toast({
    variant: "info",
    message: "Tip: PageUp/PageDown to scroll chat history. Home/End jump to first/last message.",
    duration: 8_000
  });
}
