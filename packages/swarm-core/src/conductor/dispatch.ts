import type { Subtask } from "../frontier/types.ts";
import type { Router } from "../router/index.ts";

function eligible(sub: Subtask, completed: Set<string>, running: Set<string>): boolean {
  if (completed.has(sub.id) || running.has(sub.id)) return false;
  return sub.dependsOn.every(dep => completed.has(dep));
}

export function pickNextWorkerSubtask(
  plan: Subtask[], completed: Set<string>, running: Set<string>, router: Router
): Subtask | null {
  for (const sub of plan) {
    if (router.classify(sub) !== "worker") continue;
    if (!eligible(sub, completed, running)) continue;
    if (!router.canDispatch(sub)) continue;
    return sub;
  }
  return null;
}

export function pickNextFrontierSubtask(
  plan: Subtask[], completed: Set<string>, running: Set<string>
): Subtask | null {
  for (const sub of plan) {
    if (sub.complexity !== "hard" && sub.complexity !== "extra-hard") continue;
    if (!eligible(sub, completed, running)) continue;
    return sub;
  }
  return null;
}
