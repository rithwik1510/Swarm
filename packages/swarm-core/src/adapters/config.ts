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

export async function loadConfig(swarmHome: string): Promise<SwarmConfig> {
  const p = configPath(swarmHome);
  if (!existsSync(p)) return defaultConfig();
  try {
    const raw = readFileSync(p, "utf8");
    const parsed = JSON.parse(raw) as Partial<SwarmConfig>;
    return mergeWithDefaults(parsed);
  } catch {
    return defaultConfig();
  }
}

export async function saveConfig(swarmHome: string, cfg: Partial<SwarmConfig>): Promise<void> {
  if (!existsSync(swarmHome)) mkdirSync(swarmHome, { recursive: true });
  const merged = mergeWithDefaults(cfg);
  writeFileSync(configPath(swarmHome), JSON.stringify(merged, null, 2));
}

function mergeWithDefaults(partial: Partial<SwarmConfig>): SwarmConfig {
  const d = defaultConfig();
  return {
    frontier: { ...d.frontier, ...(partial.frontier ?? {}) },
    workers: { ...d.workers, ...(partial.workers ?? {}) }
  };
}
