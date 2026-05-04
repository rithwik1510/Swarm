import type { Subtask } from "../frontier/types.ts";

export type Destination = "worker" | "frontier";

/**
 * The Router decides where each Frontier-planned subtask goes. v0 rules:
 *   - easy + medium → Worker pool
 *   - hard + extra-hard → Frontier executor role
 * Plus file-set disjointness across in-flight Workers.
 *
 * The router is stateful only in the disjointness check; classification
 * comes from the planner's tag, not regex (the design moved from regex
 * heuristic to planner-tag dispatch).
 */
export class Router {
  private inflight = new Map<string, Set<string>>(); // workerId -> files

  classify(subtask: Subtask): Destination {
    if (subtask.complexity === "easy" || subtask.complexity === "medium") {
      return "worker";
    }
    return "frontier";
  }

  /** Returns true if the subtask's file set is disjoint from all in-flight workers. */
  canDispatch(subtask: Subtask): boolean {
    const claimed = new Set<string>();
    for (const set of this.inflight.values()) {
      for (const f of set) claimed.add(f);
    }
    for (const f of subtask.fileSet) {
      if (claimed.has(f)) return false;
    }
    return true;
  }

  reserve(workerId: string, files: string[]): void {
    this.inflight.set(workerId, new Set(files));
  }

  release(workerId: string): void {
    this.inflight.delete(workerId);
  }

  /** Used when a Worker fails on a "easy" task; re-tag for Frontier. */
  retagAsHard(subtask: Subtask): Subtask {
    return { ...subtask, complexity: "hard" };
  }
}
