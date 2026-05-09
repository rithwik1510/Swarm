import { preflightCheck, type SwarmConfig } from "@swarm/core";

export interface WorkerReadyArgs {
  cfg: SwarmConfig;
}

export type WorkerReadyResult =
  | { ok: true }
  | { ok: false; suggested: "opencode-go" | "ollama"; reason: string };

export async function workerReady(args: WorkerReadyArgs): Promise<WorkerReadyResult> {
  const r = await preflightCheck(args.cfg);
  if (r.ok) return { ok: true };

  const reason = r.reason;
  const lower = reason.toLowerCase();
  if (lower.includes("opencode_go") || lower.includes("opencode-go")) {
    return { ok: false, suggested: "opencode-go", reason };
  }
  if (lower.includes("ollama")) {
    return { ok: false, suggested: "ollama", reason };
  }
  // Default suggestion: opencode-go.
  return { ok: false, suggested: "opencode-go", reason };
}
