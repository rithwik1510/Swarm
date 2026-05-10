import { createEffect } from "solid-js";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { TuiPlugin, TuiPluginModule } from "@opencode-ai/plugin/tui";
import { openStore, pruneOrphanWorktrees, type ServeHandle } from "@swarm/core";

/**
 * Read ~/.config/swarm/.env (set by /swarm-config when the user enters their
 * OpenCode Go key) into process.env so worker subprocesses inherit it. Lines
 * matching `KEY=value`. Quiet on errors — the file is optional.
 */
function loadSwarmEnvFile(): void {
  try {
    const path = join(homedir(), ".config", "swarm", ".env");
    if (!existsSync(path)) return;
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      const value = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
      if (!process.env[key]) process.env[key] = value;
    }
  } catch {
    // ignore — env file is optional
  }
}
import { SwarmWordmark } from "./swarm-wordmark.tsx";
import { SidebarWorkers } from "./sidebar-workers.tsx";
import { startSwarmServer } from "./swarm-server.ts";
import { ensureSwarmProviderInConfig } from "./swarm-config-bootstrap.ts";
import { PendingMergeStore } from "./session.ts";
import { showMergeReview } from "./merge-review-dialog.tsx";
import { activateSwarm } from "./swarm-activate.ts";
import { exitSwarm } from "./swarm-exit.ts";
import { SwarmModeBadge } from "./swarm-mode-badge.tsx";
import { showSwarmConfigDialog } from "./swarm-config-dialog.tsx";

const id = "swarm:opencode-plugin";

const tui: TuiPlugin = async (api) => {
  loadSwarmEnvFile();
  const repoRoot = api.state.path.directory;
  const swarmHome = `${api.state.path.state}/swarm`;
  const projectName = api.state.vcs?.branch ?? "unknown";

  // Replace the home_logo slot with the SWARM wordmark (Phase 5 component).
  // Also inject worker tiles into the sidebar via sidebar_content (the slot
  // OpenCode's own sidebar plugins — LSP, MCP, files, todos — render into).
  api.slots.register({
    order: 100,
    slots: {
      home_logo() {
        return <SwarmWordmark theme={() => api.theme.current} />;
      },
      sidebar_content() {
        return <SidebarWorkers theme={() => api.theme.current} />;
      },
      session_prompt_right() {
        return <SwarmModeBadge api={api} theme={() => api.theme.current} />;
      },
      home_prompt_right() {
        return <SwarmModeBadge api={api} theme={() => api.theme.current} />;
      }
    }
  });

  // Start the local OpenAI-compatible server. Each request runs a fresh
  // Conductor session. Server uses port 7777 by default.
  let handle: ServeHandle | null = null;
  try {
    handle = await startSwarmServer({
      repoRoot,
      swarmHome,
      projectName,
      baseBranch: api.state.vcs?.branch ?? "main"
    });
  } catch (err) {
    const msg = (err as Error).message;
    const hint = msg.includes("in use") || msg.includes("EADDRINUSE")
      ? " (port 7777 already taken — close other swarm processes and restart)"
      : "";
    api.ui.toast({
      variant: "error",
      message: `swarm server failed to start: ${msg}${hint}`,
      duration: 10_000
    });
  }

  // First-boot config bootstrap: ensure the swarm provider is registered in
  // ~/.config/swarm/opencode.json so OpenCode discovers it. Idempotent.
  if (handle) {
    await ensureSwarmProviderInConfig(handle.port).catch((err) => {
      api.ui.toast({
        variant: "warning",
        message: `swarm provider config not written: ${(err as Error).message}`
      });
    });
  }

  // Watch for pending merges and show DialogConfirm. The signal is set by
  // swarm-server when session_done fires through the conductor tee.
  createEffect(() => {
    const pending = PendingMergeStore.current();
    if (!pending) return;
    showMergeReview({
      api,
      pending,
      onResolved: () => PendingMergeStore.set(null)
    });
  });

  // Slash commands: /swarm activates frontier+worker mode, /swarm-exit reverts
  // to the Claude CLI passthrough, /swarm-cleanup prunes orphaned worktrees.
  api.command.register(() => [
    {
      title: "Swarm: activate (frontier + workers)",
      value: "swarm.activate",
      slash: { name: "swarm" },
      category: "Swarm",
      async onSelect() {
        await activateSwarm({ api, swarmHome });
      }
    },
    {
      title: "Swarm: exit (back to Claude CLI)",
      value: "swarm.exit",
      slash: { name: "swarm-exit" },
      category: "Swarm",
      onSelect() {
        exitSwarm(api);
      }
    },
    {
      title: "Swarm: configure (frontier + worker)",
      value: "swarm.config",
      slash: { name: "swarm-config" },
      category: "Swarm",
      onSelect() {
        showSwarmConfigDialog({ api, swarmHome });
      }
    },
    {
      title: "Swarm: cleanup orphaned worktrees",
      value: "swarm.cleanup",
      slash: { name: "swarm-cleanup" },
      category: "Swarm",
      async onSelect() {
        const store = openStore({ path: `${swarmHome}/sessions.db` });
        try {
          const r = await pruneOrphanWorktrees(swarmHome, store);
          api.ui.toast({
            variant: "success",
            message: `swarm cleanup: removed ${r.removed.length}, preserved ${r.preserved.length}`
          });
        } finally {
          store.close();
        }
      }
    }
  ]);

  api.lifecycle.onDispose(async () => {
    handle?.stop();
  });
};

const plugin: TuiPluginModule & { id: string } = { id, tui };
export default plugin;
