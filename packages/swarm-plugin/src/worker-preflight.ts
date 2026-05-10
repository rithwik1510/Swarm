import { preflightCheck, type SwarmConfig } from "@swarm/core";

export interface WorkerReadyArgs {
  cfg: SwarmConfig;
}

export type WorkerReadyResult =
  | { ok: true }
  | { ok: false; suggested: "opencode-go" | "ollama"; reason: string };

/**
 * Resolve which worker backend will actually be used given the config + env.
 * Mirrors the logic inside `preflightCheck` so we can probe the right URL.
 */
function resolveWorkerKind(cfg: SwarmConfig): "opencode_go" | "ollama" {
  const want = cfg.workers.defaultBackend;
  if (want === "opencode_go") return "opencode_go";
  if (want === "ollama") return "ollama";
  // auto
  return process.env.OPENCODE_GO_API_KEY ? "opencode_go" : "ollama";
}

/**
 * Probe whether ollama is actually reachable. preflightCheck only validates
 * the config shape — it doesn't catch "ollama configured but not running",
 * which is the most common failure on a fresh machine. We probe the standard
 * `/api/version` endpoint with a short timeout so we fail fast.
 */
async function ollamaReachable(): Promise<boolean> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1500);
    const res = await fetch("http://localhost:11434/api/version", { signal: ctrl.signal });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Probe whether the OpenCode Go API is reachable. We hit /v1/models with the
 * provided API key — a 200/401 both mean the host is alive, which is what we
 * care about (the key may still be wrong; that's a separate failure mode).
 */
async function opencodeGoReachable(baseURL: string): Promise<boolean> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2500);
    const res = await fetch(`${baseURL.replace(/\/$/, "")}/models`, {
      headers: { authorization: `Bearer ${process.env.OPENCODE_GO_API_KEY ?? ""}` },
      signal: ctrl.signal
    });
    clearTimeout(timer);
    // 200 = reachable + auth ok; 401 = reachable but bad key (still "alive").
    return res.status === 200 || res.status === 401;
  } catch {
    return false;
  }
}

export async function workerReady(args: WorkerReadyArgs): Promise<WorkerReadyResult> {
  const r = await preflightCheck(args.cfg);
  if (!r.ok) {
    const reason = r.reason;
    const lower = reason.toLowerCase();
    if (lower.includes("opencode_go") || lower.includes("opencode-go")) {
      return { ok: false, suggested: "opencode-go", reason };
    }
    if (lower.includes("ollama")) {
      return { ok: false, suggested: "ollama", reason };
    }
    return { ok: false, suggested: "opencode-go", reason };
  }

  // Config-shape preflight passed. Now probe the actual backend so we don't
  // let activation succeed when the worker URL is dead.
  const kind = resolveWorkerKind(args.cfg);
  if (kind === "ollama") {
    const alive = await ollamaReachable();
    if (!alive) {
      return {
        ok: false,
        suggested: "ollama",
        reason: "Ollama is configured but http://localhost:11434 isn't responding. Start ollama (`ollama serve`) and pull qwen3-coder:7b, or switch the worker backend to OpenCode Go via /swarm-config."
      };
    }
  } else {
    const alive = await opencodeGoReachable(args.cfg.workers.openCodeGoBaseUrl);
    if (!alive) {
      return {
        ok: false,
        suggested: "opencode-go",
        reason: `OpenCode Go is configured but ${args.cfg.workers.openCodeGoBaseUrl} isn't reachable. Check your network, or switch to Ollama via /swarm-config.`
      };
    }
  }

  return { ok: true };
}
