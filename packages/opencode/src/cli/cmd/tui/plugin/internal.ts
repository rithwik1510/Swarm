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
import {
  ensureSwarmProviderInConfig,
  removeSwarmProviderFromConfig,
} from "@swarm/opencode-plugin/swarm-config-bootstrap"
import type { TuiPlugin, TuiPluginModule } from "@opencode-ai/plugin/tui"
import { Flag } from "@opencode-ai/core/flag/flag"

export type InternalTuiPlugin = TuiPluginModule & {
  id: string
  tui: TuiPlugin
}

// The swarm plugin's HTTP server hardcodes port 7777. Keeping the literal
// here too is a small ergonomic loss for a meaningful gain — see the
// pre-seed comment below. If we ever make the port dynamic, both call sites
// move to a shared constant.
const SWARM_DEFAULT_PORT = 7777

// Module-eval side effects that align opencode.json with the plugin's
// runtime state BEFORE OpenCode's TUI mounts. OpenCode reads the provider
// list from ~/.config/swarm/opencode.json exactly once at TUI startup; any
// later write (including the plugin's tui() init) is invisible until the
// next boot. The chicken-and-egg this used to create — first bun dev after
// a `rm opencode.json` would always show "Swarm activation failed: loaded
// providers do not include 'swarm'", forcing a second restart — is fixed
// by doing the work HERE, where it runs strictly before that read pass.
//
// Two paths, symmetric:
//   - plugin enabled  → ensure swarm provider entry IS in opencode.json
//   - plugin disabled → ensure swarm provider entry IS NOT in opencode.json
//
// Both run async-fire-and-forget. Tested empirically: the side effect lands
// before the provider read because internal.ts is imported during TUI
// module evaluation, which is upstream of OpenCode's config-load layer.
//
// If the plugin's tui() init later fails to actually bind 7777, its catch
// block in index.tsx calls removeSwarmProviderFromConfig() to undo this
// pre-seed and show a blocking dialog. So a failed bind never strands the
// user with a phantom-provider entry — even with this eager write.
if (process.env.OPENCODE_DISABLE_SWARM_PLUGIN) {
  void removeSwarmProviderFromConfig().catch(() => {
    // logging would require pulling logger deps into this module; silent
    // failure is acceptable because the only consequence is a phantom-
    // provider error the user already has remediation steps for in
    // ~/.config/swarm/swarm-plugin.log and our README.
  })
} else {
  void ensureSwarmProviderInConfig(SWARM_DEFAULT_PORT).catch(() => {
    // Same posture: swallow filesystem hiccups. If this write fails, the
    // plugin's tui() init still runs ensureSwarmProviderInConfig as a
    // second attempt, so we have two chances to land the config.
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
