import { Mutex } from "async-mutex";

/**
 * Per-design directive D7-7: ALL git shell-outs in the Conductor serialize
 * through a single async mutex. Prevents Conductor↔Conductor races on
 * `git apply`, `git worktree add/remove`, `git pull --rebase`, `git commit`.
 * Conductor↔Frontier-subprocess races are handled separately by the
 * index.lock retry-with-backoff in `wrapper.ts`.
 */
export class GitApplyMutex {
  private readonly mu = new Mutex();

  run<T>(fn: () => Promise<T>): Promise<T> {
    return this.mu.runExclusive(fn);
  }
}
