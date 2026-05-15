import { createEffect } from "solid-js";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { TuiPlugin, TuiPluginModule } from "@opencode-ai/plugin/tui";
import { openStore, pruneOrphanWorktrees, type ServeHandle } from "@swarm/core";

/**
 * Append-only startup log at ~/.config/swarm/swarm-plugin.log. Lets us trace
 * what happened across multiple bun dev restarts — invaluable when the TUI
 * boots into a phantom-provider retry loop and the user has no other signal
 * about WHY the plugin's local server didn't come up. Quiet on errors; never
 * blocks plugin init.
 */
function logStartup(line: string): void {
  try {
    const dir = join(homedir(), ".config", "swarm");
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, "swarm-plugin.log"), `[${new Date().toISOString()}] ${line}\n`, "utf8");
  } catch {
    // logging is best-effort
  }
}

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
import { ensureSwarmProviderInConfig, removeSwarmProviderFromConfig } from "./swarm-config-bootstrap.ts";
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
  //
  // Self-healing contract: opencode.json's `swarm` provider entry only makes
  // sense when this server is up. The two pieces of state — on-disk config
  // and in-process server — must agree. So:
  //   - on bind success: ensureSwarmProviderInConfig writes the entry
  //   - on bind failure: removeSwarmProviderFromConfig strips the entry
  //
  // Without the strip on failure, OpenCode reads a stale opencode.json from
  // a previous successful run, registers `swarm/conductor` as a provider, and
  // dispatches every chat to http://127.0.0.1:7777 → "Cannot connect to API:
  // Unable to connect" with exponential backoff retries forever (16s in the
  // user's screenshot was attempt 5: 1→2→4→8→16). The 10s ephemeral toast
  // that previously surfaced bind failures was easy to miss while the spinner
  // was crashing, so the user spent multiple sessions chasing a phantom.
  let handle: ServeHandle | null = null;
  try {
    handle = await startSwarmServer({
      repoRoot,
      swarmHome,
      projectName,
      baseBranch: api.state.vcs?.branch ?? "main"
    });
    logStartup(`startup ok port=${handle.port}`);
  } catch (err) {
    const msg = (err as Error).message;
    const hint = msg.includes("in use") || msg.includes("EADDRINUSE")
      ? "Another bun dev or stale process is holding port 7777. " +
        "Run `Get-NetTCPConnection -LocalPort 7777` (PowerShell) or " +
        "`netstat -ano | findstr 7777` (cmd) to find the PID, then taskkill it."
      : "Check ~/.config/swarm/swarm-plugin.log for the full trace.";
    logStartup(`startup FAILED: ${msg}`);

    // Self-heal: remove the swarm provider entry so OpenCode doesn't continue
    // dispatching to a phantom URL. User falls back to anthropic/openai/etc.
    let removed = false;
    try {
      await removeSwarmProviderFromConfig();
      removed = true;
      logStartup(`self-heal: removed swarm provider from opencode.json`);
    } catch (cleanupErr) {
      logStartup(`self-heal FAILED: ${(cleanupErr as Error).message}`);
    }

    // Visible dialog (NOT a toast — toasts disappear in 10s and the user
    // misses them when other UI is active). User must explicitly dismiss.
    api.ui.dialog.replace(() =>
      api.ui.DialogConfirm({
        title: "Swarm server failed to start",
        message:
          `${msg}\n\n${hint}\n\n` +
          (removed
            ? `The 'swarm' provider has been auto-removed from ~/.config/swarm/opencode.json so chat won't hit a phantom URL. Restart bun dev to retry binding the server.`
            : `WARNING: could not auto-clean opencode.json. If you see "Cannot connect to API" errors, manually delete ~/.config/swarm/opencode.json and restart bun dev.`),
        onConfirm() { api.ui.dialog.clear(); },
        onCancel() { api.ui.dialog.clear(); }
      })
    );
  }

  // First-boot config bootstrap: ensure the swarm provider is registered in
  // ~/.config/swarm/opencode.json so OpenCode discovers it. Idempotent.
  if (handle) {
    await ensureSwarmProviderInConfig(handle.port).catch((err) => {
      logStartup(`provider config write FAILED: ${(err as Error).message}`);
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
    },
    {
      title: "Swarm: init AGENTS.md template",
      value: "swarm.init",
      slash: { name: "swarm-init" },
      category: "Swarm",
      async onSelect() {
        const { existsSync, writeFileSync } = await import("node:fs");
        const { join } = await import("node:path");
        const { detectProjectType, renderStarterAgentsMd } = await import("./swarm-init.ts");
        const path = join(repoRoot, "AGENTS.md");
        if (existsSync(path)) {
          api.ui.toast({ variant: "warning", message: "AGENTS.md already exists — not overwriting." });
          return;
        }
        const type = detectProjectType(repoRoot);
        writeFileSync(path, renderStarterAgentsMd(type), "utf8");
        api.ui.toast({
          variant: "success",
          message: `Wrote AGENTS.md template for ${type} project. Edit it to match your conventions.`
        });
      }
    }
  ]);

  api.lifecycle.onDispose(async () => {
    handle?.stop();
  });
};

const plugin: TuiPluginModule & { id: string } = { id, tui };
export default plugin;
