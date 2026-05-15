import type { FrontierCLI, Subtask, RepoContext } from "../frontier/index.ts";
import type { WorkerBackend, WorkerTask, WorkerResult } from "../worker/index.ts";
import type { Update } from "../ipc/types.ts";
import { Router } from "../router/index.ts";
import { newId } from "../ipc/id.ts";
import { GitApplyMutex } from "../git/mutex.ts";
import { createWorktreeSet, removeWorktreeSet, addWorker, removeWorker, type WorktreeSet } from "./worktrees.ts";
import { buildRepoContext } from "./repo-context.ts";
import { buildContextBrief, buildFrontierOssFeedback, type OssFeedbackEntry } from "../worker/file-edit.ts";
import { pickNextWorkerSubtask, pickNextFrontierSubtask } from "./dispatch.ts";
import { applyWorkerPatch, rebaseStagingOnFrontier } from "./staging.ts";
import { spawnClaudeText } from "../server/claude-relay.ts";
import { appendMemory } from "../context/memory.ts";

export interface ConductorConfig {
  frontier: FrontierCLI;
  workerBackend: WorkerBackend;
  /** Absolute path to the user's repo root. */
  repoRoot: string;
  /** Absolute path under which session worktrees are created. */
  swarmHome: string;
  /** Cap on parallel OSS workers. Default 1 (serial; context-continuity rationale). */
  maxConcurrent?: number;
  /** Periodic staging-rebase tick in ms. Default 30_000. */
  rebaseIntervalMs?: number;
  /** Shell command run after `git apply --3way` and before commit. Exit 0 = accept patch.
   *  Non-zero = revert + retag as hard (frontier rescues). Run in the staging worktree. */
  verifyCommand?: string;
  /** Hard timeout for verifyCommand in ms. Defaults to 60_000 in applyWorkerPatch. */
  verifyTimeoutMs?: number;
}

export class Conductor {
  private readonly frontier: FrontierCLI;
  private readonly workerBackend: WorkerBackend;
  private readonly repoRoot: string;
  private readonly swarmHome: string;
  private readonly maxConcurrent: number;
  private readonly rebaseIntervalMs: number;
  private readonly verifyCommand?: string;
  private readonly verifyTimeoutMs?: number;

  constructor(cfg: ConductorConfig) {
    this.frontier = cfg.frontier;
    this.workerBackend = cfg.workerBackend;
    this.repoRoot = cfg.repoRoot;
    this.swarmHome = cfg.swarmHome;
    this.maxConcurrent = cfg.maxConcurrent ?? 1;
    this.rebaseIntervalMs = cfg.rebaseIntervalMs ?? 30_000;
    this.verifyCommand = cfg.verifyCommand;
    this.verifyTimeoutMs = cfg.verifyTimeoutMs;
  }

  async *run(userTask: string, signal: AbortSignal): AsyncIterable<Update> {
    const sessionId = newId();
    const router = new Router();
    const mutex = new GitApplyMutex();

    // All session state lives here — no class fields, no cross-session leakage.
    const plan: Subtask[] = [];
    const completed = new Set<string>();
    const running = new Set<string>();
    // Subtasks that have permanently failed (worker AND frontier both errored).
    // Without this set, a frontier subtask that throws on every dispatch would
    // be picked up forever by pickNextFrontierSubtask in a 100-events-per-second
    // loop. Mark-and-skip terminates the dispatch loop cleanly.
    const failed = new Set<string>();
    // subtaskId → workerId of the most recent worker that failed on that
    // subtask before it was retagged-as-hard. Lets us emit frontier_rescued
    // events that link the failed worker tile in the sidebar to its eventual
    // successful frontier rescue, so the user sees the honest cost story.
    const subtaskToFailedWorker = new Map<string, string>();
    // Track the latest frontier model/cli that locked for the rescue path.
    // Frontier executor emits model_locked once early; we keep the value to
    // include it in the frontier_rescued event payload without an extra lookup.
    let lastFrontierCli: string | undefined;
    let lastFrontierModel: string | undefined;
    const ossFeedbackQueue: OssFeedbackEntry[] = [];
    const events: Update[] = [];
    const inflight = new Set<Promise<void>>();
    let totalCost = 0;
    let workerBusy = false;
    let frontierBusy = false;

    const push = (u: Update) => events.push(u);

    // Track every spawned async task. The `.catch(() => {})` wrapper means
    // Promise.race([...inflight, tick]) never rejects — runWorker/runFrontier
    // handle their own errors internally.
    const track = (p: Promise<void>): Promise<void> => {
      const safe: Promise<void> = p.catch(() => {});
      inflight.add(safe);
      safe.finally(() => { inflight.delete(safe); });
      return safe;
    };

    const retagAsHard = (sub: Subtask) => {
      const retagged = router.retagAsHard(sub);
      const idx = plan.findIndex(s => s.id === sub.id);
      if (idx >= 0) plan[idx] = retagged;
    };

    // Abort coordination: ac is our internal controller; parent signal propagates into it.
    const ac = new AbortController();
    const onParent = () => ac.abort();
    signal.addEventListener("abort", onParent, { once: true });

    let set: WorktreeSet | null = null;
    let repoCtx: RepoContext | null = null;
    let rebaseTimer: ReturnType<typeof setInterval> | null = null;

    // Single OSS worker lifecycle.
    // CRITICAL: applyWorkerPatch runs BEFORE workerBusy=false so the next
    // dispatch sees up-to-date staging (apply-before-release ordering invariant).
    const runWorker = async (sub: Subtask): Promise<void> => {
      const workerId = `w-${sub.id}`;
      router.reserve(workerId, sub.fileSet);
      running.add(sub.id);
      let w: { workerId: string; path: string; branch: string } | null = null;
      try {
        w = await addWorker(set!, this.repoRoot, workerId, mutex);
        push({ type: "worker_spawn", workerId: w.workerId, subtaskId: sub.id, backend: this.workerBackend.name, model: "auto" });

        // Rebuild brief on every dispatch — reflects the current completed set.
        const contextBrief = buildContextBrief({ userTask, allSubtasks: plan, completedIds: completed });
        const task: WorkerTask = {
          id: w.workerId, subtaskId: sub.id, desc: sub.desc,
          fileSet: sub.fileSet, worktreePath: w.path, contextBrief,
          agentsMd: repoCtx?.agentsMd,
          memory: repoCtx?.memory
        };

        let result: WorkerResult;
        try {
          result = await this.workerBackend.run(task, ac.signal, (e) => {
            if (e.type === "model_locked") {
              push({ type: "worker_model_locked", workerId: w!.workerId, backend: this.workerBackend.name, model: e.model });
            } else if (e.type === "progress") {
              push({ type: "worker_progress", workerId: w!.workerId, chunk: e.chunk });
            }
          });
        } catch (err) {
          push({ type: "worker_failed", workerId: w.workerId, error: (err as Error).message });
          subtaskToFailedWorker.set(sub.id, w.workerId);
          retagAsHard(sub);
          return;
        }

        if (result.status !== "done" || !result.patchPath) {
          push({ type: "worker_failed", workerId: w.workerId, error: result.stdoutTail || "worker reported failed" });
          subtaskToFailedWorker.set(sub.id, w.workerId);
          retagAsHard(sub);
          return;
        }

        // Apply BEFORE releasing the slot — guarantees the next worker's
        // worktree branches from staging that already includes this patch.
        const applyResult = await applyWorkerPatch({ stagingPath: set!.staging, patchPath: result.patchPath, mutex, verifyCommand: this.verifyCommand, verifyTimeoutMs: this.verifyTimeoutMs });
        if (!applyResult.applied) {
          push({ type: "worker_failed", workerId: w.workerId, error: `apply failed: ${applyResult.reason}` });
          subtaskToFailedWorker.set(sub.id, w.workerId);
          retagAsHard(sub);
          return;
        }

        totalCost += result.costUsd;
        completed.add(sub.id);
        ossFeedbackQueue.push({ subtask: sub, filesChanged: result.filesChanged });
        push({ type: "worker_done", workerId: w.workerId, result });
      } finally {
        router.release(workerId);
        running.delete(sub.id);
        workerBusy = false;
        if (w) await removeWorker(set!, this.repoRoot, w.workerId, mutex).catch(() => {});
      }
    };

    // Single Frontier executor lifecycle.
    // OSS feedback flows in via extraContext — never mutates subtask.desc.
    const runFrontier = async (fsub: Subtask): Promise<void> => {
      running.add(fsub.id);
      try {
        const drained = ossFeedbackQueue.splice(0, ossFeedbackQueue.length);
        const extraContext = buildFrontierOssFeedback({ completedSinceLastFrontierCall: drained });
        const patch = await this.frontier.execute(
          fsub,
          set!.frontier,
          extraContext.length > 0 ? extraContext : undefined,
          (e) => {
            if (e.type === "model_locked") {
              lastFrontierCli = e.cli;
              lastFrontierModel = e.model;
              push({ type: "frontier_model_locked", subtaskId: fsub.id, cli: e.cli, model: e.model });
            } else if (e.type === "progress") {
              push({ type: "frontier_msg", chunk: e.chunk });
            }
          }
        );
        totalCost += patch.costUsd ?? 0;
        completed.add(fsub.id);
        push({ type: "frontier_done", subtaskId: fsub.id, patchPath: patch.patchPath });
        // If this subtask had a failed worker that was retagged-as-hard, this
        // execution is the rescue path. Emit frontier_rescued so the sidebar
        // can annotate the failed worker tile with "↳ rescued by frontier".
        const rescuedWorkerId = subtaskToFailedWorker.get(fsub.id);
        if (rescuedWorkerId) {
          push({
            type: "frontier_rescued",
            subtaskId: fsub.id,
            rescuedWorkerId,
            cli: lastFrontierCli ?? "unknown",
            model: lastFrontierModel ?? "auto"
          });
          subtaskToFailedWorker.delete(fsub.id);
        }
      } catch (err) {
        push({ type: "frontier_failed", subtaskId: fsub.id, error: (err as Error).message });
        // Permanently fail the subtask. Without this, the dispatch loop
        // re-picks the same hard subtask immediately and re-throws, looping
        // hundreds of times per second.
        failed.add(fsub.id);
      } finally {
        running.delete(fsub.id);
        frontierBusy = false;
      }
    };

    yield { type: "session_started", sessionId, userTask };

    try {
      set = await createWorktreeSet({ repoRoot: this.repoRoot, swarmHome: this.swarmHome, sessionId, mutex });

      const ctx = await buildRepoContext(set.frontier, this.repoRoot);
      repoCtx = ctx;
      const planResult = await this.frontier.plan(userTask, ctx);
      plan.push(...planResult.subtasks);
      push({ type: "plan_ready", plan: [...plan] });

      // Empty-plan fast path: the planner decided no subtasks are warranted
      // (chat / greeting / question / unclear ask). The planner ALREADY
      // produced an answer for these cases — claude/codex saw the user's
      // input, decided it wasn't a coding task, and answered conversationally.
      // We use that answer directly via planResult.directResponse, which
      // avoids a second claude call entirely (was previously taking 10-30s
      // extra) and avoids the "Asking Claude CLI…" intermediate state.
      //
      // Only fall back to a fresh claude spawn if the planner returned
      // neither subtasks nor a direct response (defensive — shouldn't happen
      // with the current adapters, but keeps the contract honest).
      if (plan.length === 0) {
        // Drain plan_ready first so the header appears before the body.
        while (events.length > 0) yield events.shift()!;
        if (planResult.directResponse && planResult.directResponse.trim().length > 0) {
          yield { type: "frontier_msg", chunk: planResult.directResponse };
        } else {
          // Fallback: planner returned neither subtasks nor an answer.
          yield { type: "frontier_msg", chunk: "\n💬 Asking Claude CLI…\n\n" };
          try {
            let yielded = false;
            for await (const text of spawnClaudeText(
              [
                "--model", "sonnet",
                "--max-turns", "1",
                "--output-format", "stream-json",
                "--print",
                "--verbose",
                "-p", userTask
              ],
              { cwd: this.repoRoot, signal: ac.signal, timeoutMs: 60_000 }
            )) {
              if (ac.signal.aborted) break;
              yielded = true;
              yield { type: "frontier_msg", chunk: text };
            }
            if (!yielded && !ac.signal.aborted) {
              yield { type: "frontier_msg", chunk: "(claude returned no output)\n" };
            }
          } catch (err) {
            yield { type: "frontier_msg", chunk: `\n[chat error] ${(err as Error).message}\n` };
          }
        }
        // Fall through — dispatch loop exits immediately (no subtasks),
        // finally runs cleanup, and session_done is yielded.
      }

      rebaseTimer = setInterval(() => {
        if (!set || ac.signal.aborted) return;
        rebaseStagingOnFrontier({ stagingPath: set.staging, frontierBranch: set.frontierBranch, mutex })
          .then(r => { if (r.ok) push({ type: "staging_rebased" }); })
          .catch(() => {});
      }, this.rebaseIntervalMs);

      // Main dispatch loop — wakes on ANY in-flight task settling or 25ms tick.
      while (!ac.signal.aborted) {
        // Drain queued events first.
        while (events.length > 0) yield events.shift()!;

        // Try to dispatch one OSS worker.
        if (!workerBusy) {
          const sub = pickNextWorkerSubtask(plan, completed, running, router, failed);
          if (sub) {
            workerBusy = true;
            track(runWorker(sub));
          }
        }

        // Try to dispatch one Frontier executor (runs concurrent with OSS worker).
        if (!frontierBusy) {
          const fsub = pickNextFrontierSubtask(plan, completed, running, failed);
          if (fsub) {
            frontierBusy = true;
            track(runFrontier(fsub));
          }
        }

        // Termination: nothing in-flight, no queued events, nothing left to dispatch.
        if (inflight.size === 0 && events.length === 0) {
          const moreW = pickNextWorkerSubtask(plan, completed, running, router, failed);
          const moreF = pickNextFrontierSubtask(plan, completed, running, failed);
          if (!moreW && !moreF) break;
        }

        // Wait for any in-flight task to settle, or a 25ms safety tick.
        const tick = new Promise<void>(r => setTimeout(r, 25));
        if (inflight.size > 0) {
          await Promise.race<void>([...inflight, tick]);
        } else {
          await tick;
        }
      }

      // Drain remaining events pushed since the last drain.
      while (events.length > 0) yield events.shift()!;
    } finally {
      // Cleanup ordering (invariant: must be in this order):
      // 1. Detach parent abort listener
      // 2. Abort internal controller (winds down in-flight workers/frontier)
      // 3. Stop rebase timer
      // 4. Wait for all in-flight tasks to settle
      // 5. Drain any final events
      // 6. Close frontier subprocess
      // 7. Remove worktrees
      signal.removeEventListener("abort", onParent);
      ac.abort();
      if (rebaseTimer) clearInterval(rebaseTimer);
      if (inflight.size > 0) await Promise.allSettled([...inflight]);
      while (events.length > 0) yield events.shift()!;
      try { await this.frontier.close(); } catch {}
      // Persist a session summary to <repoRoot>/.swarm/memory.md so the next
      // session's planner has context for "continue yesterday's work."
      try {
        const date = new Date().toISOString().slice(0, 10);
        const completedList = [...completed].join(", ") || "(none)";
        const failedList = [...failed].join(", ") || "(none)";
        const summary = [
          `## ${date} — ${userTask.slice(0, 80)}`,
          `Completed: ${completedList}`,
          `Failed: ${failedList}`,
          `Cost: $${totalCost.toFixed(4)}`,
          ``
        ].join("\n");
        appendMemory(this.repoRoot, summary);
      } catch (err) {
        // memory.md write failure is non-fatal — session_done still fires — but
        // surface it so the user knows cross-session memory wasn't persisted.
        push({
          type: "frontier_msg",
          chunk: `\n[swarm] Warning: failed to write .swarm/memory.md — ${(err as Error).message}\n`
        });
      }
      // Cap worktree removal at 5s — `git worktree remove` can hang
      // indefinitely on Windows when index locks linger. We'd rather leave
      // a stale worktree behind than freeze the user's TUI; /swarm-cleanup
      // can scrub them later.
      if (set) {
        const removal = removeWorktreeSet(set, this.repoRoot, mutex, { removeStaging: false }).catch(() => {});
        const deadline = new Promise<void>((r) => setTimeout(r, 5_000));
        await Promise.race([removal, deadline]);
      }
    }

    yield {
      type: "session_done",
      sessionId,
      totalCostUsd: totalCost,
      completedSubtaskIds: [...completed],
      failedSubtaskIds: [...failed]
    };
  }
}
