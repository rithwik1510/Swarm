import { gitRun } from "../git/wrapper.ts";
import { loadAgentsMd } from "../context/agents-md.ts";
import { loadMemory } from "../context/memory.ts";
import type { RepoContext } from "../frontier/types.ts";

export async function buildRepoContext(rootPath: string): Promise<RepoContext> {
  const agentsMd = loadAgentsMd(rootPath);
  const memory = loadMemory(rootPath);
  const r = await gitRun(["ls-files"], { cwd: rootPath });
  if (r.exitCode !== 0) {
    return { rootPath, tree: "", hints: { error: r.stderr.trim() }, agentsMd, memory };
  }
  const all = r.stdout.split("\n").filter(p => p.length > 0);
  const truncated = all.length > 500;
  const tree = truncated
    ? all.slice(0, 500).join("\n") + "\n...truncated at 500 paths"
    : all.join("\n");
  return { rootPath, tree, agentsMd, memory };
}
