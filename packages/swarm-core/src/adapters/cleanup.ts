import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { SwarmStore } from "../persist/store.ts";

export interface CleanupResult {
  removed: string[];
  preserved: string[];
}

/**
 * Remove sess-* dirs whose session row is ended OR has no row.
 * Active sessions (endedAt null) are preserved per design directive #9.
 */
export async function pruneOrphanWorktrees(swarmHome: string, store: SwarmStore): Promise<CleanupResult> {
  const removed: string[] = [];
  const preserved: string[] = [];
  if (!existsSync(swarmHome)) return { removed, preserved };

  const entries = readdirSync(swarmHome).filter((n) => n.startsWith("sess-"));
  for (const name of entries) {
    const dir = join(swarmHome, name);
    try {
      if (!statSync(dir).isDirectory()) continue;
    } catch {
      continue;
    }
    const sessionId = name.slice("sess-".length);
    const session = await store.getSession(sessionId);
    const isActive = session && session.endedAt === null;
    if (isActive) {
      preserved.push(dir);
      continue;
    }
    try {
      rmSync(dir, { recursive: true, force: true });
      removed.push(dir);
    } catch {
      // best effort; skip
    }
  }
  return { removed, preserved };
}
