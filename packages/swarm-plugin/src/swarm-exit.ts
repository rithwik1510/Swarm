import type { TuiPluginApi } from "@opencode-ai/plugin/tui";

export function exitSwarm(api: TuiPluginApi): void {
  api.model.set({ providerID: "swarm", modelID: "claude-cli" });
  api.ui.toast({
    variant: "info",
    message: "Swarm deactivated. Back to Claude CLI passthrough."
  });
}
