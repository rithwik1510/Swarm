import HomeFooter from "../feature-plugins/home/footer"
import HomeTips from "../feature-plugins/home/tips"
import SidebarContext from "../feature-plugins/sidebar/context"
import SidebarMcp from "../feature-plugins/sidebar/mcp"
import SidebarLsp from "../feature-plugins/sidebar/lsp"
import SidebarTodo from "../feature-plugins/sidebar/todo"
import SidebarFiles from "../feature-plugins/sidebar/files"
import SidebarFooter from "../feature-plugins/sidebar/footer"
import PluginManager from "../feature-plugins/system/plugins"
import SessionV2Debug from "../feature-plugins/system/session-v2"
import SwarmPlugin from "@swarm/opencode-plugin"
import { removeSwarmProviderFromConfig } from "@swarm/opencode-plugin/swarm-config-bootstrap"
import type { TuiPlugin, TuiPluginModule } from "@opencode-ai/plugin/tui"
import { Flag } from "@opencode-ai/core/flag/flag"

export type InternalTuiPlugin = TuiPluginModule & {
  id: string
  tui: TuiPlugin
}

// Symmetric self-heal for the disabled-via-env path. When the swarm plugin is
// loaded, its index.tsx ensures opencode.json reflects the running server (or
// strips the entry on bind failure). When the plugin is DISABLED via the env
// flag, neither codepath runs — but a stale opencode.json from a previous
// plugin-on boot still routes `swarm/conductor` at 127.0.0.1:7777, where
// nothing is listening. OpenCode then dispatches every chat to a phantom URL
// and the user sees an unbreakable "Cannot connect to API" retry loop.
//
// Run the cleanup at module-eval time (before TUI mount) so OpenCode's first
// config read sees a clean file. Best-effort and quiet — we never want to
// block boot on a filesystem hiccup.
if (process.env.OPENCODE_DISABLE_SWARM_PLUGIN) {
  void removeSwarmProviderFromConfig().catch(() => {
    // logging the failure here would require pulling logger deps into this
    // module; we accept silent failure because the only consequence is the
    // user keeps seeing the phantom-provider error and we already point at
    // ~/.config/swarm/swarm-plugin.log + the manual rm command in our docs.
  })
}

export const INTERNAL_TUI_PLUGINS: InternalTuiPlugin[] = [
  HomeFooter,
  HomeTips,
  SidebarContext,
  SidebarMcp,
  SidebarLsp,
  SidebarTodo,
  SidebarFiles,
  SidebarFooter,
  PluginManager,
  ...(Flag.OPENCODE_EXPERIMENTAL_EVENT_SYSTEM ? [SessionV2Debug] : []),
  // OPENCODE_DISABLE_SWARM_PLUGIN=1 boots without the swarm plugin —
  // used by scripts/probe-no-plugin.ts as a regression guardrail and by
  // bisect runs when chasing fork-vs-vanilla behavior differences.
  ...(process.env.OPENCODE_DISABLE_SWARM_PLUGIN ? [] : [SwarmPlugin]),
]
