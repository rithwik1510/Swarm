import { gitRun } from "../git/wrapper.ts";
import { loadAgentsMd } from "../context/agents-md.ts";
import { loadMemory } from "../context/memory.ts";
import type { RepoContext } from "../frontier/types.ts";

/**
 * Build the RepoContext consumed by FrontierCLI.plan() and the worker
 * context brief.
 *
 * Two paths are needed because:
 *   - `worktreePath` is the frontier git worktree (a fresh HEAD checkout
 *     at session start). git ls-files runs here so the file listing
 *     reflects the actual tree the frontier is working in.
 *   - `repoRoot` is the user's real repo root. AGENTS.md and
 *     .swarm/memory.md live there. memory.md in particular is often
 *     gitignored, so reading it from the worktree (which doesn't have
 *     uncommitted files) would silently return empty — defeating the
 *     cross-session memory architecture.
 *
 * When the caller has only one path (e.g. unit tests or the embed
 * example), pass the same value for both.
 */
export async function buildRepoContext(worktreePath: string, repoRoot: string): Promise<RepoContext> {
  const agentsMd = loadAgentsMd(repoRoot);
  const memory = loadMemory(repoRoot);
  const r = await gitRun(["ls-files"], { cwd: worktreePath });
  if (r.exitCode !== 0) {
    return { rootPath: worktreePath, tree: "", hints: { error: r.stderr.trim() }, agentsMd, memory };
  }
  const all = r.stdout.split("\n").filter(p => p.length > 0);
  const truncated = all.length > 500;
  const tree = truncated
    ? all.slice(0, 500).join("\n") + "\n...truncated at 500 paths"
    : all.join("\n");
  return { rootPath: worktreePath, tree, agentsMd, memory };
}
