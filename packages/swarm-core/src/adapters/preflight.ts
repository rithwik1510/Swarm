import { resolveAdapters, ResolveError, type ResolveEnv, type ResolvedAdapters } from "./resolve.ts";
import type { SwarmConfig } from "./config.ts";

export interface PreflightOk {
  ok: true;
  env: ResolveEnv;
  resolved: ResolvedAdapters;
}
export interface PreflightFail {
  ok: false;
  env: ResolveEnv;
  reason: string;
}
export type PreflightResult = PreflightOk | PreflightFail;

export async function preflightCheck(cfg: SwarmConfig): Promise<PreflightResult> {
  const env: ResolveEnv = {
    OPENCODE_GO_API_KEY: process.env.OPENCODE_GO_API_KEY,
    hasClaude: await hasBinary("claude"),
    hasCodex: await hasBinary("codex")
  };
  try {
    const resolved = resolveAdapters(cfg, env);
    return { ok: true, env, resolved };
  } catch (e) {
    if (e instanceof ResolveError) return { ok: false, env, reason: e.message };
    return { ok: false, env, reason: (e as Error).message };
  }
}

async function hasBinary(name: string): Promise<boolean> {
  const which = process.platform === "win32" ? "where" : "which";
  try {
    const proc = Bun.spawn({
      cmd: [which, name],
      stdout: "pipe",
      stderr: "ignore"
    });
    const code = await proc.exited;
    return code === 0;
  } catch {
    return false;
  }
}
