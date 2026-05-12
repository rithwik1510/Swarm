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

/**
 * Inverse of ensureSwarmProviderInConfig. Strips the `swarm` provider entry
 * from ~/.config/swarm/opencode.json. Idempotent (no-op if already absent).
 *
 * Why: the swarm provider URL (http://127.0.0.1:<port>) only works while the
 * plugin's in-process HTTP server is alive. If startSwarmServer fails (port
 * conflict, init throw, anything), leaving the provider entry in opencode.json
 * makes OpenCode dispatch every chat to a phantom URL. The user sees
 * "Cannot connect to API: Unable to connect" with exponential backoff retries
 * forever. Calling this on bind failure breaks that loop — OpenCode falls
 * back cleanly to whatever other providers the user has configured.
 */
export async function removeSwarmProviderFromConfig(): Promise<void> {
  const configPath = join(homedir(), ".config", "swarm", "opencode.json");
  if (!existsSync(configPath)) return;

  let cfg: OpencodeConfig;
  try {
    cfg = JSON.parse(readFileSync(configPath, "utf8")) as OpencodeConfig;
  } catch {
    // If the file is corrupt, leave it alone — backup-on-corruption already
    // happens in the ensure path. Removing it here would lose user data.
    return;
  }

  if (!cfg.provider || !(PROVIDER_KEY in cfg.provider)) return;

  delete cfg.provider[PROVIDER_KEY];

  // If that was the only provider, drop the empty object so the file stays clean.
  if (Object.keys(cfg.provider).length === 0) delete cfg.provider;

  writeFileSync(configPath, JSON.stringify(cfg, null, 2) + "\n", "utf8");
}
