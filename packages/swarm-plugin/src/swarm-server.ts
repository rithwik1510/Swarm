import {
  Conductor, openStore, applyUpdateToStore, newId, serveSwarm,
  loadConfig, preflightCheck,
  type ServeHandle, type SwarmStore, type BridgeContext, type Update
} from "@swarm/core";
import { mkdirSync } from "node:fs";
import { applyUpdateToSidebar, PendingMergeStore } from "./session.ts";

export interface StartSwarmServerOptions {
  /** Project root where swarm runs (the directory the user opened in OpenCode). */
  repoRoot: string;
  /** swarmHome for state, worktrees, sessions.db. */
  swarmHome: string;
  /** Project name recorded on session rows (e.g. git branch). */
  projectName: string;
  /** Base branch to diff against and merge into. Default: "main". */
  baseBranch?: string;
}

/**
 * Start the local OpenAI-compatible server.
 *
 * IMPORTANT: config + preflight are resolved PER-REQUEST inside runConductor,
 * NOT at server boot. This is non-obvious but correct: the user can change
 * worker backends, supply an OpenCode Go API key, or switch frontier CLIs via
 * /swarm-config AFTER the server has booted, and we want those changes to
 * take effect on the next prompt without a TUI restart. An earlier
 * implementation cached `resolved` (or the failure reason) at boot, which
 * caused the `swarm preflight: ... OPENCODE_GO_API_KEY env var is not set`
 * error to be thrown forever even after the user successfully set the key
 * via the in-TUI config dialog.
 *
 * Cost: each request runs ~100ms of preflight (where claude / where codex +
 * config-shape validation). Acceptable for human-driven prompts; cache if
 * load tests show it's a bottleneck.
 */
export async function startSwarmServer(opts: StartSwarmServerOptions): Promise<ServeHandle> {
  mkdirSync(opts.swarmHome, { recursive: true });
  const store: SwarmStore = openStore({ path: `${opts.swarmHome}/sessions.db` });
  const baseBranch = opts.baseBranch ?? "main";

  const handle = serveSwarm({
    port: 7777,
    runConductor: async (userTask, signal) => {
      // Re-read config + re-run preflight on EVERY request so /swarm-config
      // changes take effect without restart. preflightCheck reads
      // process.env.OPENCODE_GO_API_KEY live, so an API key set via the
      // dialog (which mutates process.env in this same process) is picked
      // up here without delay.
      const cfg = await loadConfig(opts.swarmHome);
      const pre = await preflightCheck(cfg);
      if (!pre.ok) {
        throw new Error(`swarm preflight: ${pre.reason}`);
      }
      const resolved = pre.resolved;

      const sessionId = newId();
      const turnId = newId();
      const conductor = new Conductor({
        frontier: resolved.frontier,
        workerBackend: resolved.workerBackend,
        repoRoot: opts.repoRoot,
        swarmHome: opts.swarmHome,
        rebaseIntervalMs: 30_000,
        verifyCommand: cfg.verifyCommand,
        verifyTimeoutMs: cfg.verifyTimeoutMs
      });
      const ctx: BridgeContext = {
        sessionId,
        turnId,
        projectName: opts.projectName,
        projectPath: opts.repoRoot,
        frontierCli: resolved.frontierCli,
        workerIdToRowId: new Map(),
        workerStdouts: new Map(),
        frontierTranscript: { value: "" }
      };
      const stagingBranch = `swarm/${sessionId}/staging`;
      // Track whether the session actually produced any code changes. The
      // merge-review dialog must only fire when there's something to merge —
      // otherwise a chat-only "hi" session pops a dialog whose stagingDiff
      // resolves to empty/error, the dialog hangs in "Loading staging diff…",
      // input stays disabled, and the chat appears frozen even though the
      // SSE stream completed cleanly. Fixed by gating PendingMergeStore.set
      // on at least one worker_done event.
      let producedChanges = false;
      // Wrap Conductor.run() so each Update tees into:
      //   1. sidebar singleton signals (worker tiles)
      //   2. persist bridge (sessions.db row updates)
      //   3. pendingMerge signal on session_done IF code was changed
      // ...before yielding to the SSE translator → OpenCode chat UI.
      return tee(conductor.run(userTask, signal), async (u: Update) => {
        try { applyUpdateToSidebar(u); } catch {
          // sidebar update failure must not break the stream
        }
        try {
          const tagged = u.type === "session_started" ? { ...u, sessionId } :
                          u.type === "session_done"    ? { ...u, sessionId } : u;
          await applyUpdateToStore(store, tagged, ctx);
        } catch {
          // Persistence is best-effort.
        }
        if (u.type === "worker_done") {
          producedChanges = true;
        }
        if (u.type === "session_done" && producedChanges) {
          PendingMergeStore.set({
            sessionId,
            repoRoot: opts.repoRoot,
            baseBranch,
            stagingBranch
          });
        }
      });
    }
  });

  await handle.ready;
  return handle;
}

async function* tee<T>(src: AsyncIterable<T>, side: (item: T) => Promise<void>): AsyncIterable<T> {
  for await (const item of src) {
    await side(item);
    yield item;
  }
}
