import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const AGENTS_MD_MAX_BYTES = 4096;

/**
 * Read AGENTS.md from the repo root and return its trimmed content. Returns
 * "" if the file is missing. Truncates at AGENTS_MD_MAX_BYTES and appends a
 * marker so the planner can see the content was cut.
 *
 * AGENTS.md is the open standard (Linux Foundation / AAIF, hosted at
 * https://agents.md/) for project conventions read by AI coding agents.
 * Swarm injects this content into the planner's system prompt and into
 * every worker's context brief so workers know layout, commands, style,
 * and never-touch rules before they start coding.
 */
export function loadAgentsMd(repoRoot: string): string {
  const path = join(repoRoot, "AGENTS.md");
  if (!existsSync(path)) return "";
  try {
    const raw = readFileSync(path, "utf8");
    const trimmed = raw.trim();
    if (Buffer.byteLength(trimmed, "utf8") <= AGENTS_MD_MAX_BYTES) return trimmed;
    return trimmed.slice(0, AGENTS_MD_MAX_BYTES) + "\n\n[truncated by swarm at 4096 bytes]";
  } catch {
    return "";
  }
}
