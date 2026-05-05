import { ClaudeFrontier } from "../frontier/claude.ts";
import { CodexFrontier } from "../frontier/codex.ts";
import { OpenCodeGoBackend } from "../worker/opencode-go.ts";
import { OllamaBackend } from "../worker/ollama.ts";
import type { FrontierCLI } from "../frontier/index.ts";
import type { WorkerBackend } from "../worker/index.ts";
import type { SwarmConfig } from "./config.ts";

export interface ResolveEnv {
  OPENCODE_GO_API_KEY: string | undefined;
  hasClaude: boolean;
  hasCodex: boolean;
}

export interface ResolvedAdapters {
  frontier: FrontierCLI;
  workerBackend: WorkerBackend;
  /** Which CLI was picked. Used by the plugin to populate sessions.frontier_cli. */
  frontierCli: "claude" | "codex";
  /** Human-readable summary suitable for the preflight banner / log. */
  summary: string;
}

export class ResolveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResolveError";
  }
}

export function resolveAdapters(cfg: SwarmConfig, env: ResolveEnv): ResolvedAdapters {
  // --- Frontier ---
  let frontier: FrontierCLI;
  let frontierName: string;
  let frontierCli: "claude" | "codex";
  const want = cfg.frontier.cli;

  if (want === "claude") {
    if (!env.hasClaude) {
      throw new ResolveError(
        `config.frontier.cli=claude but 'claude' binary not on PATH. Install Claude Code from https://claude.ai/code`
      );
    }
    frontier = new ClaudeFrontier({ model: cfg.frontier.claudeModel });
    frontierName = `claude (${cfg.frontier.claudeModel})`;
    frontierCli = "claude";
  } else if (want === "codex") {
    if (!env.hasCodex) {
      throw new ResolveError(
        `config.frontier.cli=codex but 'codex' binary not on PATH. Install OpenAI Codex CLI.`
      );
    }
    frontier = new CodexFrontier({ model: cfg.frontier.codexModel });
    frontierName = `codex (${cfg.frontier.codexModel || "default"})`;
    frontierCli = "codex";
  } else {
    // auto: prefer claude when both are installed (tie-break per design)
    if (env.hasClaude) {
      frontier = new ClaudeFrontier({ model: cfg.frontier.claudeModel });
      frontierName = `claude (${cfg.frontier.claudeModel})`;
      frontierCli = "claude";
    } else if (env.hasCodex) {
      frontier = new CodexFrontier({ model: cfg.frontier.codexModel });
      frontierName = `codex (${cfg.frontier.codexModel || "default"})`;
      frontierCli = "codex";
    } else {
      throw new ResolveError(
        `no frontier CLI found on PATH. Install one:\n  • Claude Code: https://claude.ai/code\n  • Codex: https://github.com/openai/codex`
      );
    }
  }

  // --- Worker backend ---
  let workerBackend: WorkerBackend;
  let workerName: string;
  const wantW = cfg.workers.defaultBackend;

  if (wantW === "opencode_go") {
    if (!env.OPENCODE_GO_API_KEY) {
      throw new ResolveError(
        `config.workers.defaultBackend=opencode_go but OPENCODE_GO_API_KEY env var is not set.`
      );
    }
    workerBackend = new OpenCodeGoBackend({
      apiKey: env.OPENCODE_GO_API_KEY,
      baseUrl: cfg.workers.openCodeGoBaseUrl,
      modelPriority: cfg.workers.modelPriority
    });
    workerName = `opencode_go (${cfg.workers.modelPriority[0] ?? "auto"})`;
  } else if (wantW === "ollama") {
    workerBackend = new OllamaBackend({ model: "qwen3-coder:7b" });
    workerName = `ollama (qwen3-coder:7b)`;
  } else {
    // auto: opencode_go if key is set, else ollama
    if (env.OPENCODE_GO_API_KEY) {
      workerBackend = new OpenCodeGoBackend({
        apiKey: env.OPENCODE_GO_API_KEY,
        baseUrl: cfg.workers.openCodeGoBaseUrl,
        modelPriority: cfg.workers.modelPriority
      });
      workerName = `opencode_go (${cfg.workers.modelPriority[0] ?? "auto"})`;
    } else {
      workerBackend = new OllamaBackend({ model: "qwen3-coder:7b" });
      workerName = `ollama (qwen3-coder:7b)`;
    }
  }

  return {
    frontier,
    workerBackend,
    frontierCli,
    summary: `frontier: ${frontierName} · workers: ${workerName}`
  };
}
