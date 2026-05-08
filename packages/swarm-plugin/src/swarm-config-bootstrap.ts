import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

interface OpencodeConfig {
  $schema?: string;
  provider?: Record<string, ProviderEntry>;
  [k: string]: unknown;
}

interface ProviderEntry {
  npm?: string;
  options?: { baseURL?: string; apiKey?: string;[k: string]: unknown };
  models?: Record<string, { name?: string;[k: string]: unknown }>;
  [k: string]: unknown;
}

const PROVIDER_KEY = "swarm";
const MODEL_KEY = "conductor";

/**
 * Ensure ~/.config/swarm/opencode.json contains a provider entry for our
 * local server pointing at http://127.0.0.1:<port>/v1. Idempotent.
 *
 * The provider uses npm: "@ai-sdk/openai-compatible" which is in OpenCode's
 * provider registry (packages/opencode/src/provider/provider.ts:101). The
 * apiKey is a constant placeholder — our local server doesn't authenticate
 * requests, but the @ai-sdk/openai-compatible package requires the field.
 */
export async function ensureSwarmProviderInConfig(port: number): Promise<void> {
  const configDir = join(homedir(), ".config", "swarm");
  const configPath = join(configDir, "opencode.json");
  mkdirSync(configDir, { recursive: true });

  let cfg: OpencodeConfig = {};
  if (existsSync(configPath)) {
    try {
      cfg = JSON.parse(readFileSync(configPath, "utf8")) as OpencodeConfig;
    } catch {
      // Corrupt file — back it up and start fresh so we don't clobber data
      // silently. The user can recover from .opencode.json.bak if needed.
      const backup = `${configPath}.bak.${Date.now()}`;
      try {
        writeFileSync(backup, readFileSync(configPath, "utf8"));
      } catch {
        // best effort
      }
      cfg = {};
    }
  }

  const wantBaseURL = `http://127.0.0.1:${port}/v1`;
  const existing = cfg.provider?.[PROVIDER_KEY];
  const alreadyOK =
    existing &&
    existing.npm === "@ai-sdk/openai-compatible" &&
    existing.options?.baseURL === wantBaseURL &&
    existing.models?.["conductor"] !== undefined &&
    existing.models?.["claude-cli"] !== undefined;

  if (alreadyOK) return;

  cfg.$schema ??= "https://opencode.ai/config.json";
  cfg.provider ??= {};
  cfg.provider[PROVIDER_KEY] = {
    npm: "@ai-sdk/openai-compatible",
    options: {
      baseURL: wantBaseURL,
      apiKey: "swarm-localhost"
    },
    models: {
      "claude-cli": {
        name: "Claude CLI"
      },
      "conductor": {
        name: "swarm"
      }
    }
  };

  writeFileSync(configPath, JSON.stringify(cfg, null, 2) + "\n", "utf8");
}
