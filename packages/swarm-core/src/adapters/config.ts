import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface SwarmConfig {
  frontier: {
    /** "auto" → detect by which binary is on PATH; tie-break: claude. */
    cli: "claude" | "codex" | "auto";
    /** Passed to ClaudeFrontier as `model` option. Default: "sonnet". */
    claudeModel: string;
    /** Passed to CodexFrontier; "" lets the codex CLI config decide. */
    codexModel: string;
  };
  workers: {
    /** "auto" → opencode_go if OPENCODE_GO_API_KEY set, else ollama. */
    defaultBackend: "opencode_go" | "ollama" | "auto";
    /** OpenCode Go model priority list. */
    modelPriority: string[];
    /** Override the default opencode.ai/zen/v1 endpoint if needed. */
    openCodeGoBaseUrl: string;
  };
  /** Shell command run after `git apply --3way` and before commit. Exit 0 = accept patch.
   *  Non-zero = revert + retag as hard (frontier rescues). Run in the staging worktree. */
  verifyCommand?: string;
  /** Hard timeout for verifyCommand in milliseconds. Defaults to 60_000 (60s). */
  verifyTimeoutMs?: number;
}

export function defaultConfig(): SwarmConfig {
  return {
    frontier: { cli: "auto", claudeModel: "sonnet", codexModel: "" },
    workers: {
      defaultBackend: "auto",
      // Verified against https://opencode.ai/zen/v1/models on 2026-05-07.
      // Ordered: free tier first, then strong-code paid workers.
      // The previous default ("minimax-m2.7-free") returned 401 with
      // "Model minimax-m2.7-free not supported" because the -free suffix
      // is not a real id on OpenCode Go.
      modelPriority: ["big-pickle", "qwen3.6-plus", "glm-5.1", "kimi-k2.6"],
      openCodeGoBaseUrl: "https://opencode.ai/zen/v1"
    }
  };
}

function configPath(swarmHome: string): string {
  return join(swarmHome, "config.json");
}

/**
 * IDs known to have been the default at some point but no longer valid on
 * OpenCode Go. If any of these appear in a user's saved modelPriority we
 * assume the user never picked a model themselves and replace the list with
 * the current default. Saves users from having to nuke ~/.local/state/swarm/
 * by hand after a model-id change.
 */
const STALE_WORKER_MODEL_IDS = new Set(["minimax-m2.7-free", "kimi-k2.5", "glm-5"]);

function migrateLegacyConfig(cfg: SwarmConfig): SwarmConfig {
  const priority = cfg.workers.modelPriority;
  const hasStale = priority.length === 0 || priority.some((id) => STALE_WORKER_MODEL_IDS.has(id));
  if (!hasStale) return cfg;
  return {
    ...cfg,
    workers: { ...cfg.workers, modelPriority: defaultConfig().workers.modelPriority }
  };
}

export async function loadConfig(swarmHome: string): Promise<SwarmConfig> {
  const p = configPath(swarmHome);
  if (!existsSync(p)) return defaultConfig();
  let cfg: SwarmConfig;
  try {
    const raw = readFileSync(p, "utf8");
    const parsed = JSON.parse(raw) as Partial<SwarmConfig>;
    cfg = mergeWithDefaults(parsed);
  } catch {
    return defaultConfig();
  }
  const migrated = migrateLegacyConfig(cfg);
  // If migration changed something, persist the rewrite so subsequent loads
  // are stable and the file on disk reflects current truth.
  if (migrated !== cfg) {
    try {
      writeFileSync(p, JSON.stringify(migrated, null, 2));
    } catch {
      // Best-effort. If we can't write, the in-memory value is still fixed
      // and the next save (from /swarm-config) will overwrite anyway.
    }
  }
  return migrated;
}

export async function saveConfig(swarmHome: string, cfg: Partial<SwarmConfig>): Promise<void> {
  if (!existsSync(swarmHome)) mkdirSync(swarmHome, { recursive: true });
  const merged = mergeWithDefaults(cfg);
  writeFileSync(configPath(swarmHome), JSON.stringify(merged, null, 2));
}

function mergeWithDefaults(partial: Partial<SwarmConfig>): SwarmConfig {
  const d = defaultConfig();
  const merged: SwarmConfig = {
    frontier: { ...d.frontier, ...(partial.frontier ?? {}) },
    workers: { ...d.workers, ...(partial.workers ?? {}) }
  };
  if (partial.verifyCommand !== undefined) merged.verifyCommand = partial.verifyCommand;
  if (partial.verifyTimeoutMs !== undefined) merged.verifyTimeoutMs = partial.verifyTimeoutMs;
  return merged;
}
