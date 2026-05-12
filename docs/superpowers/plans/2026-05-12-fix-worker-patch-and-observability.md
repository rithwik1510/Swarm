# Fix worker-patch failure + session observability gaps — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make swarm OSS workers actually produce patches end-to-end (currently 100% silent failure on new-file tasks), make the TUI honestly report when frontier rescues workers, and verify each fix by re-running "make me a snake game" and confirming the cost-saving thesis works.

**Architecture:** Five small, independently committable fixes ordered by impact and tested with `bun test` + one manual end-to-end re-run after the load-bearing fix lands. Each task has an explicit before-state evidence step (what's broken right now) and an after-state verification step (what proves it's actually fixed). No new abstractions; smallest-possible surgical change at each failure boundary identified in the 2026-05-12 investigation.

**Tech Stack:** Bun 1.3+, TypeScript, `bun:test`, `bun:sqlite`, Solid (TUI plugin), git CLI, OpenCode TUI plugin API.

---

## Background

This plan implements the fixes diagnosed during the 2026-05-12 systematic-debugging investigation of the snake-game session (`01KRD9T2B09XESZMXM2DZNTX3Q`). Key evidence:

- **Snake-game session DB:** 3 workers (`scaffold`, `styles`, `game-logic`), all `status=failed`, `patch_applied=0`, `stdout_tail="apply failed: worker produced no changes"`.
- **Staging git log:** 2 frontier-rescue commits landed (`scaffold`, `styles`), 0 worker commits, 0 frontier commits for `game-logic/renderer/controls/polish`.
- **Empirical test:** `git diff HEAD` on a worktree with a new untracked file in a new directory returns the empty string — the worker's patch-capture command at [packages/swarm-core/src/worker/opencode-go.ts:74](packages/swarm-core/src/worker/opencode-go.ts:74) misses untracked files entirely.
- **Bisect:** `OPENCODE_DISABLE_SWARM_PLUGIN=1` boots vanilla OpenCode with a normal layout; with the plugin enabled, the `SwarmModeBadge` in `session_prompt_right` was breaking flex layout. A simplified badge (no `<box>` wrapper, `createMemo` predicate) is already in place but unverified.

The five failure points and their fixes:

| # | Failure | Root cause | Fix surface |
|---|---|---|---|
| 1 | TUI layout collapses with plugin enabled | `<box>` wrapper in `SwarmModeBadge` inside Prompt's flex row | Already changed; need manual verification + scaffolding cleanup |
| 2 | Workers produce 0-byte patches for new files | `git diff HEAD` excludes untracked files | Replace with `git add -A && git diff --cached HEAD` |
| 3 | `session_done` doesn't say which subtasks completed/failed | Update payload has only `totalCostUsd` | Add `completedSubtaskIds` and `failedSubtaskIds` to payload |
| 4 | Sidebar doesn't show "frontier rescued this worker" | No event for the worker→frontier handoff | New `frontier_rescued` event; sidebar consumes it |
| 5 | Frontier executor failures lost (no row in workers table for `frontier-*` workerIds) | `worker_failed` for `frontier-*` IDs silently dropped by bridge | New `frontier_failed` event; persist to a new `session_errors` table |

---

## File Structure

| File | Status | Responsibility |
|---|---|---|
| `packages/swarm-plugin/src/index.tsx` | Modify | Remove the temporary `SWARM_DISABLE_*` bisect toggles introduced 2026-05-12 |
| `packages/swarm-plugin/src/swarm-mode-badge.tsx` | Already-modified | Confirm the simplified badge (no `<box>`, `createMemo`) is in place; this plan does not edit it further |
| `packages/swarm-core/src/worker/opencode-go.ts` | Modify | Replace the broken diff-capture with `git add -A && git diff --cached HEAD` |
| `packages/swarm-core/src/worker/file-edit.test.ts` | Modify (add tests) | New test that proves the untracked-file failure mode and proves the fix |
| `packages/swarm-core/src/ipc/types.ts` | Modify | Add `completedSubtaskIds`/`failedSubtaskIds` to `session_done`; add `frontier_rescued` + `frontier_failed` event types |
| `packages/swarm-core/src/conductor/index.ts` | Modify | Track completed/failed sets and emit them on session_done; emit `frontier_rescued` after a successful frontier rescue; emit `frontier_failed` on frontier executor exceptions |
| `packages/swarm-core/src/conductor/conductor.test.ts` | Modify | Assert the new event fields and types fire correctly |
| `packages/swarm-core/src/persist/schema.ts` | Modify | Add `session_errors` table |
| `packages/swarm-core/src/persist/store.ts` | Modify | Add `session_errors` raw-SQL DDL + `insertSessionError(...)` method |
| `packages/swarm-core/src/persist/bridge.ts` | Modify | Handle `frontier_failed` → store.insertSessionError |
| `packages/swarm-core/src/persist/bridge.test.ts` | Modify | Test that frontier_failed writes a row to session_errors |
| `packages/swarm-plugin/src/session.ts` | Modify | Handle `frontier_rescued` event; track rescued worker IDs |
| `packages/swarm-plugin/src/sidebar-workers.tsx` | Modify | Render "↳ rescued by frontier" annotation on rescued worker tiles |

---

## Task 1: Verify the SwarmModeBadge fix and remove bisect scaffolding

**Goal:** Confirm the simplified `SwarmModeBadge` (already edited 2026-05-12) actually fixes the layout regression. If yes, remove the temporary bisect toggle scaffolding so we ship clean code. If no, the rest of the plan is suspended until we re-diagnose.

**Files:**
- Modify: `packages/swarm-plugin/src/index.tsx` (remove lines added 2026-05-12 — the `SWARM_DISABLE_*` env-flag toggles)
- Already-modified: `packages/swarm-plugin/src/swarm-mode-badge.tsx` (no further edit)

- [ ] **Step 1: Manual UI verification with no env overrides**

In a Windows Terminal:

```powershell
$env:OPENCODE_DISABLE_SWARM_PLUGIN=$null
$env:SWARM_DISABLE_PROMPT_RIGHT=$null
$env:SWARM_DISABLE_HOME_LOGO=$null
$env:SWARM_DISABLE_SIDEBAR=$null
cd C:\Users\posan\.gstack\projects\Newidea\opencode-Mutli-Model
bun dev
```

Then in the TUI: type `/swarm` and press Enter. Expected:
- The chat area fills the terminal window (prompt stays at the bottom edge)
- No orphan text fragments along the right column
- The `● SWARM` badge appears in the prompt's right slot
- PageUp scrolls chat history

If any of those are still broken, STOP. Capture a screenshot and re-open the systematic-debugging skill — the simplified badge wasn't the right fix and the bisect needs to widen. Do not proceed to Task 2.

- [ ] **Step 2: Remove the bisect-toggle scaffolding from `packages/swarm-plugin/src/index.tsx`**

Replace the block between `// OpenCode's own sidebar plugins — LSP, MCP, files, todos — render into).` and the closing `});` of `api.slots.register({...})` with the original four-slot registration:

```ts
  // OpenCode's own sidebar plugins — LSP, MCP, files, todos — render into).
  api.slots.register({
    order: 100,
    slots: {
      home_logo() {
        return <SwarmWordmark theme={() => api.theme.current} />;
      },
      sidebar_content() {
        return <SidebarWorkers theme={() => api.theme.current} />;
      },
      session_prompt_right() {
        return <SwarmModeBadge api={api} theme={() => api.theme.current} />;
      },
      home_prompt_right() {
        return <SwarmModeBadge api={api} theme={() => api.theme.current} />;
      }
    }
  });
```

Also delete the now-unused `logStartup` call for the bisect-toggle line (the one with text `slot bisect toggles:`).

- [ ] **Step 3: Re-run the TUI to confirm no regression after scaffolding removal**

```powershell
bun dev
```

Same expected outcome as Step 1. If it regressed, revert this commit (`git restore packages/swarm-plugin/src/index.tsx`) and STOP.

- [ ] **Step 4: Commit**

```powershell
git add packages/swarm-plugin/src/index.tsx packages/swarm-plugin/src/swarm-mode-badge.tsx
git commit -m "swarm-plugin: fix SwarmModeBadge layout regression — drop inner <box>, memoize predicate"
```

---

## Task 2: Fix worker patch capture (THE cost-thesis blocker)

**Goal:** Make `OpenCodeGoBackend.run()` produce a non-empty patch when the worker writes a new file. Prove by unit test that the failure mode exists pre-fix and disappears post-fix. Then re-run "make me a snake game" in the TUI and observe workers actually landing patches without frontier rescue.

**Files:**
- Modify: `packages/swarm-core/src/worker/opencode-go.ts:74-76` (the diff-capture command)
- Modify: `packages/swarm-core/src/worker/file-edit.test.ts` (add a new test)

- [ ] **Step 1: Read the current state of the failing line**

Open `packages/swarm-core/src/worker/opencode-go.ts` and confirm lines 74-76 currently read:

```ts
        const diff = await gitRun(["diff", "--no-color", "HEAD"], { cwd: task.worktreePath });
        const patchPath = join(task.worktreePath, "result.patch");
        writeFileSync(patchPath, diff.stdout);
```

If they don't (e.g., someone else already changed them), reconcile the difference before continuing.

- [ ] **Step 2: Add a failing test**

Open `packages/swarm-core/src/worker/file-edit.test.ts`. Append the following test at the end of the file (after the last existing test):

```ts
import { test, expect } from "bun:test";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

function initRepo(dir: string): void {
  spawnSync("git", ["init", "-q"], { cwd: dir });
  spawnSync("git", ["config", "user.email", "t@t"], { cwd: dir });
  spawnSync("git", ["config", "user.name", "t"], { cwd: dir });
  writeFileSync(join(dir, "README"), "hi\n");
  spawnSync("git", ["add", "."], { cwd: dir });
  spawnSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
}

test("worker diff-capture: new file in new directory produces non-empty patch", () => {
  // Repro of the snake-game bug: worker writes snake-game/index.html into
  // a worktree where snake-game/ doesn't exist yet. Prior to the fix,
  // `git diff HEAD` returned "" because untracked files are invisible.
  const dir = mkdtempSync(join(tmpdir(), "swarm-worker-diff-"));
  initRepo(dir);
  mkdirSync(join(dir, "snake-game"));
  writeFileSync(join(dir, "snake-game", "index.html"), "<!DOCTYPE html>\n");

  // OLD behaviour (kept here as a regression guard against re-introducing
  // the bug). Should produce an empty string.
  const oldDiff = spawnSync("git", ["diff", "--no-color", "HEAD"], { cwd: dir, encoding: "utf8" });
  expect(oldDiff.stdout.trim()).toBe("");

  // NEW behaviour. After `git add -A`, `git diff --cached HEAD` sees the
  // new file and produces a unified diff.
  spawnSync("git", ["add", "-A"], { cwd: dir });
  const newDiff = spawnSync("git", ["diff", "--no-color", "--cached", "HEAD"], { cwd: dir, encoding: "utf8" });
  expect(newDiff.stdout).toContain("snake-game/index.html");
  expect(newDiff.stdout).toContain("+<!DOCTYPE html>");
});
```

- [ ] **Step 3: Run the new test, expect it to PASS already**

```powershell
cd C:\Users\posan\.gstack\projects\Newidea\opencode-Mutli-Model\packages\swarm-core
bun test src/worker/file-edit.test.ts
```

Expected: the new test passes — both assertions hold true. This is a *characterization* test that locks in the diff semantics; the next step actually changes the production code that uses these commands. (We pivot from "failing test → make it pass" to "characterize the git behavior, then change the worker to use the correct command" because the bug isn't in our function's logic but in our choice of git invocation.)

- [ ] **Step 4: Fix the worker diff-capture in `packages/swarm-core/src/worker/opencode-go.ts`**

Replace lines 74-76 (the three lines from Step 1) with:

```ts
        // git diff HEAD excludes untracked files, so a worker that creates
        // a new file in a new directory would produce an empty patch and
        // the conductor would treat the task as failed. Stage everything
        // first so newly created files become visible, then diff --cached.
        await gitRun(["add", "-A"], { cwd: task.worktreePath });
        const diff = await gitRun(["diff", "--no-color", "--cached", "HEAD"], { cwd: task.worktreePath });
        const patchPath = join(task.worktreePath, "result.patch");
        writeFileSync(patchPath, diff.stdout);
```

- [ ] **Step 5: Run all swarm-core tests, confirm nothing regressed**

```powershell
cd C:\Users\posan\.gstack\projects\Newidea\opencode-Mutli-Model\packages\swarm-core
bun test
```

Expected: 100 of 100 tests pass (the existing count from `Progress-8may.md`). The new test from Step 2 also passes. No failures.

- [ ] **Step 6: Commit**

```powershell
git add packages/swarm-core/src/worker/opencode-go.ts packages/swarm-core/src/worker/file-edit.test.ts
git commit -m "swarm-core: worker patch-capture stages untracked files first — fixes empty-patch failures"
```

- [ ] **Step 7: End-to-end verification — re-run the snake game**

In a fresh `bun dev` session, type `/swarm` to activate, then type `make me a snake game` and let it run to completion. While it's running, watch the sidebar worker tiles.

After session_done, run:

```powershell
cd C:\Users\posan\.gstack\projects\Newidea\opencode-Mutli-Model
bun -e "import { Database } from 'bun:sqlite'; const db = new Database('C:/Users/posan/.local/state/swarm/swarm/sessions.db', { readonly: true }); const last = db.query('SELECT id FROM sessions ORDER BY started_at DESC LIMIT 1').get(); const turn = db.query('SELECT id FROM turns WHERE session_id=? ORDER BY turn_index DESC LIMIT 1').get(last.id); console.log('=== workers for latest session ==='); for (const w of db.query('SELECT task_text, model_used, status, patch_applied, stdout_tail FROM workers WHERE turn_id=?').all(turn.id)) console.log(w);"
```

Expected outcome:
- **At least one worker row has `status='done'` and `patch_applied=1`** — this is the proof point. Prior to this fix, all worker rows had `status='failed'`. Now an easy task (scaffold, styles) should land via the worker path, not via frontier rescue.
- Cost reported in the merge-review dialog should be lower than the prior $0.26 (workers shouldn't accrue much; frontier accrual should drop because fewer tasks need rescue).
- `snake-game/` directory in staging should now contain at least `index.html`, `style.css`, AND `game.js` (game-logic was a worker task too — should now succeed).

If none of the workers succeed (still all-failed), STOP. The fix didn't take. Re-open systematic-debugging and check whether the LLM is actually emitting `​`​`​`file:<path>` fenced blocks at all — if not, there's a second bug (the markdown-fence one) that needs a separate fix. Run:

```powershell
bun -e "import { Database } from 'bun:sqlite'; const db = new Database('C:/Users/posan/.local/state/swarm/swarm/sessions.db', { readonly: true }); const last = db.query('SELECT id FROM sessions ORDER BY started_at DESC LIMIT 1').get(); const turn = db.query('SELECT id FROM turns WHERE session_id=? ORDER BY turn_index DESC LIMIT 1').get(last.id); console.log(db.query('SELECT stdout_tail FROM workers WHERE turn_id=? LIMIT 1').get(turn.id));"
```

The `stdout_tail` will now contain the actual LLM output (since the worker no longer hits the apply-failed path). Inspect to see whether the model is emitting the expected fence format.

- [ ] **Step 8: If Step 7 passed, write a one-line confirmation note in the plan**

```powershell
# manually edit this file, mark the date the verification succeeded
```

Add a `**Verified working:** YYYY-MM-DD HH:MM — snake-game workers landed N/6 patches via worker path` note at the top of this plan, below the **Goal:** line.

---

## Task 3: session_done carries completed and failed subtask IDs

**Goal:** The user sees exactly which subtasks landed and which didn't when a session finishes. Currently `session_done` only carries `totalCostUsd`, so a 2-of-6 outcome looks identical to a 6-of-6 outcome.

**Files:**
- Modify: `packages/swarm-core/src/ipc/types.ts:17` (`session_done` payload)
- Modify: `packages/swarm-core/src/conductor/index.ts:317` (emit site)
- Modify: `packages/swarm-core/src/conductor/conductor.test.ts` (new assertion)

- [ ] **Step 1: Extend the `Update` type for `session_done`**

In `packages/swarm-core/src/ipc/types.ts`, change the last variant of the `Update` union from:

```ts
  | { type: "session_done"; sessionId: string; totalCostUsd: number };
```

to:

```ts
  | { type: "session_done";
      sessionId: string;
      totalCostUsd: number;
      completedSubtaskIds: string[];
      failedSubtaskIds: string[];
    };
```

- [ ] **Step 2: Update the emit site in the conductor**

In `packages/swarm-core/src/conductor/index.ts` at line 317, change:

```ts
    yield { type: "session_done", sessionId, totalCostUsd: totalCost };
```

to:

```ts
    yield {
      type: "session_done",
      sessionId,
      totalCostUsd: totalCost,
      completedSubtaskIds: [...completed],
      failedSubtaskIds: [...failed]
    };
```

(`completed` and `failed` are the `Set<string>` already declared at the top of `run()`.)

- [ ] **Step 3: Run the existing conductor tests to see what breaks**

```powershell
cd C:\Users\posan\.gstack\projects\Newidea\opencode-Mutli-Model\packages\swarm-core
bun test src/conductor/conductor.test.ts
```

Expected: still passes (the existing tests only check `type === "session_done"`, not the payload shape). If anything breaks, the existing test is checking the shape — adjust it minimally.

- [ ] **Step 4: Add a new conductor test that asserts the new fields**

Open `packages/swarm-core/src/conductor/conductor.test.ts`. Find an existing happy-path test (one with `expect(types[types.length - 1]).toBe("session_done")`). Add a sibling test directly after it:

```ts
test("session_done carries completed and failed subtask IDs", async () => {
  // Reuse the same harness pattern as the test above. The simplest mix:
  // one easy subtask that the stub worker succeeds on, one hard subtask
  // that the stub frontier throws on — so we get one completed and one
  // failed.
  const conductor = new Conductor({
    frontier: stubFrontier({
      plan: [
        { id: "easy-1", desc: "do thing", complexity: "easy", fileSet: ["a.txt"], dependsOn: [] },
        { id: "hard-1", desc: "hard thing", complexity: "hard", fileSet: ["b.txt"], dependsOn: [] }
      ],
      executeImpl: async () => { throw new Error("nope"); }
    }),
    workerBackend: stubWorkerBackend({ /* succeed */ }),
    repoRoot: testRepo,
    swarmHome: testSwarmHome,
    rebaseIntervalMs: 60_000
  });
  const events: Update[] = [];
  for await (const u of conductor.run("x")) events.push(u);
  const last = events[events.length - 1];
  expect(last.type).toBe("session_done");
  if (last.type === "session_done") {
    expect(last.completedSubtaskIds).toContain("easy-1");
    expect(last.failedSubtaskIds).toContain("hard-1");
  }
});
```

(Adapt the `stubFrontier` / `stubWorkerBackend` / `testRepo` / `testSwarmHome` helpers to match what the file already uses — if names differ in the existing file, copy the pattern from the nearest passing test rather than inventing.)

- [ ] **Step 5: Run the new test, expect PASS**

```powershell
bun test src/conductor/conductor.test.ts
```

Expected: the new test passes, no other tests regress.

- [ ] **Step 6: Update the persist bridge to handle the new shape (TypeScript will require this)**

Open `packages/swarm-core/src/persist/bridge.ts`. Find the `session_done` case (around line 115):

```ts
    case "session_done":
      await store.endSession(ctx.sessionId, now, null, u.totalCostUsd);
      return;
```

This continues to work as-is — the new fields are simply not consumed by the persist layer in this task (Task 4 and 5 may use them; Task 3 doesn't need to). Confirm TypeScript still compiles:

```powershell
bun run tsc --noEmit -p tsconfig.json
```

If tsc errors out somewhere about the new fields, those will be locations where the consumer narrows to `session_done` and accesses fields — likely zero such places exist today, but check.

- [ ] **Step 7: Commit**

```powershell
git add packages/swarm-core/src/ipc/types.ts packages/swarm-core/src/conductor/index.ts packages/swarm-core/src/conductor/conductor.test.ts
git commit -m "swarm-core: session_done event carries completed and failed subtask IDs"
```

- [ ] **Step 8: Verification — re-run snake-game and inspect the session_done event**

In a fresh `bun dev` session, type `/swarm`, then `make me a snake game`. Let it run. While running, in another terminal:

```powershell
cd C:\Users\posan\.gstack\projects\Newidea\opencode-Mutli-Model
Get-Content C:\Users\posan\.config\swarm\swarm-plugin.log -Wait -Tail 0
```

(This streams the plugin log live.)

After session_done, in the swarm plugin's logging path (or by adding `logStartup(JSON.stringify(u))` temporarily to `applyUpdateToSidebar` for the `session_done` case if no logging fires), verify the event carries both arrays. If not — investigate which slot dropped the data.

---

## Task 4: Sidebar shows "↳ rescued by frontier" annotation

**Goal:** When a worker fails and the frontier successfully rescues the same subtask, the worker tile in the sidebar shows `↳ rescued by frontier (sonnet)` so the user understands what actually produced the file. Today, a failed worker tile and a successful frontier rescue have no visible link.

**Files:**
- Modify: `packages/swarm-core/src/ipc/types.ts` (new event)
- Modify: `packages/swarm-core/src/conductor/index.ts` (emit it from `runFrontier` after a successful frontier execution that was preceded by a worker failure)
- Modify: `packages/swarm-plugin/src/session.ts` (`applyUpdateToSidebar` handles new event)
- Modify: `packages/swarm-plugin/src/sidebar-workers.tsx` (render the annotation)

- [ ] **Step 1: Add the `frontier_rescued` event variant to `Update`**

In `packages/swarm-core/src/ipc/types.ts`, add a new variant before the `session_done` line:

```ts
  | { type: "frontier_rescued"; subtaskId: string; rescuedWorkerId: string; cli: string; model: string }
```

`rescuedWorkerId` is the original `workerId` from the failed `worker_spawn`/`worker_failed` events, so the sidebar can join them.

- [ ] **Step 2: Track worker→subtaskId in the conductor**

In `packages/swarm-core/src/conductor/index.ts`, near the existing `completed`/`failed` Sets (around line 50–57), add:

```ts
    // Map subtaskId → the most recent worker that attempted it (before retag).
    // Used to emit `frontier_rescued` events that join the failed worker tile
    // to the eventual frontier rescue.
    const subtaskToFailedWorker = new Map<string, string>();
```

In the `runWorker` function, on every failure path (`push({ type: "worker_failed", ... })`), record the mapping before the early `return`:

```ts
        subtaskToFailedWorker.set(sub.id, w.workerId);
```

There are three such failure paths in `runWorker` (catch at ~line 120, status-check at ~line 126, apply-failed at ~line 135). Add the same line to each, immediately before `retagAsHard(sub)`.

- [ ] **Step 3: Emit `frontier_rescued` on successful frontier rescue**

In `runFrontier` (around line 154), within the success branch (after `push({ type: "frontier_done", ... })`), add:

```ts
        const rescuedWorkerId = subtaskToFailedWorker.get(fsub.id);
        if (rescuedWorkerId) {
          // We don't have the cli/model from the frontier_model_locked event
          // here directly; pull from the latest model_locked event we pushed.
          // Simpler: use a local lastFrontierLocked variable updated in the
          // model_locked callback.
          push({
            type: "frontier_rescued",
            subtaskId: fsub.id,
            rescuedWorkerId,
            cli: lastFrontierCli ?? "unknown",
            model: lastFrontierModel ?? "auto"
          });
          subtaskToFailedWorker.delete(fsub.id);
        }
```

…and declare `let lastFrontierCli: string | undefined; let lastFrontierModel: string | undefined;` near the top of `run()`. Inside the `model_locked` callback at ~line 164, set them:

```ts
            if (e.type === "model_locked") {
              lastFrontierCli = e.cli;
              lastFrontierModel = e.model;
              push({ type: "frontier_model_locked", subtaskId: fsub.id, cli: e.cli, model: e.model });
            }
```

- [ ] **Step 4: Add a conductor test for the rescue event**

In `packages/swarm-core/src/conductor/conductor.test.ts`, add:

```ts
test("frontier_rescued fires when worker fails and frontier successfully retries", async () => {
  // Worker stub fails the easy subtask; frontier stub succeeds on retry.
  const conductor = new Conductor({
    frontier: stubFrontier({
      plan: [{ id: "t1", desc: "x", complexity: "easy", fileSet: ["a"], dependsOn: [] }],
      executeImpl: async () => ({ patchPath: "/tmp/x.patch", costUsd: 0.01, filesChanged: ["a"] })
    }),
    workerBackend: stubWorkerBackend({ shouldFail: true }),
    repoRoot: testRepo,
    swarmHome: testSwarmHome,
    rebaseIntervalMs: 60_000
  });
  const events: Update[] = [];
  for await (const u of conductor.run("x")) events.push(u);
  const rescued = events.find(e => e.type === "frontier_rescued");
  expect(rescued).toBeDefined();
  if (rescued?.type === "frontier_rescued") {
    expect(rescued.subtaskId).toBe("t1");
  }
});
```

(Again, adapt stub names to match the file's conventions.)

- [ ] **Step 5: Run the new test, expect PASS**

```powershell
cd C:\Users\posan\.gstack\projects\Newidea\opencode-Mutli-Model\packages\swarm-core
bun test src/conductor/conductor.test.ts
```

Expected: new test passes, no regressions.

- [ ] **Step 6: Extend the sidebar's `WorkerTile` shape**

In `packages/swarm-plugin/src/session.ts`, update the `WorkerTile` interface:

```ts
export interface WorkerTile {
  id: string;
  modelName: string;
  taskOneLiner: string;
  status: "queued" | "running" | "done" | "failed";
  stdoutTail: string[];
  costUsd: number;
  /** Set when this worker's subtask was rescued by the frontier. */
  rescuedBy?: { cli: string; model: string };
}
```

- [ ] **Step 7: Handle the new event in `applyUpdateToSidebar`**

In the same file, add a case to the switch:

```ts
    case "frontier_rescued":
      setActiveWorkers((list) =>
        list.map((w) =>
          w.id === u.rescuedWorkerId
            ? { ...w, rescuedBy: { cli: u.cli, model: u.model } }
            : w
        )
      );
      return;
```

- [ ] **Step 8: Render the rescue annotation in `SidebarWorkers`**

In `packages/swarm-plugin/src/sidebar-workers.tsx`, inside the `For each={SwarmSession.workers()}` body, add a `<Show when={w.rescuedBy}>` block right after the existing `<Show when={w.status === "done"}>` block:

```tsx
              <Show when={w.rescuedBy}>
                <box paddingLeft={2}>
                  <text fg={rgbaToHex(props.theme().success)}>
                    ↳ rescued by frontier ({w.rescuedBy!.model})
                  </text>
                </box>
              </Show>
```

- [ ] **Step 9: Run the swarm-plugin tests**

```powershell
cd C:\Users\posan\.gstack\projects\Newidea\opencode-Mutli-Model\packages\swarm-plugin
bun test
```

Expected: 8 of 8 tests pass (existing count). No new test file in this task — the rendering is too lightweight to merit a test, and the event handling is exercised end-to-end in the next step.

- [ ] **Step 10: Commit**

```powershell
git add packages/swarm-core/src/ipc/types.ts packages/swarm-core/src/conductor/index.ts packages/swarm-core/src/conductor/conductor.test.ts packages/swarm-plugin/src/session.ts packages/swarm-plugin/src/sidebar-workers.tsx
git commit -m "swarm: surface 'frontier rescued worker' on sidebar tiles + new frontier_rescued event"
```

- [ ] **Step 11: Verification — re-run snake-game and watch the sidebar**

Run `bun dev`, `/swarm`, `make me a snake game`. Watch the sidebar.

Expected (assuming Task 2 already landed):
- Easy tasks (scaffold, styles) succeed via the worker path with no rescue annotation
- IF any task still fails-and-rescues, that worker tile shows `↳ rescued by frontier (sonnet)` underneath

If the snake game runs entirely on workers with no rescues, this annotation never shows — that's fine, it's a regression-only display. To force-test, temporarily set `modelPriority: ["nonexistent-model-xyz"]` in `~/.local/state/swarm/swarm/config.json`, run again, and confirm the rescue label appears. Restore the config when done.

---

## Task 5: Persist frontier-executor failures

**Goal:** When the frontier executor throws (today, when `game-logic` failed silently in the snake-game session), the error is captured in the DB so post-mortem is possible. Currently `worker_failed` events with `workerId` starting with `frontier-` are silently dropped by the bridge because `ctx.workerIdToRowId.get(u.workerId)` returns `undefined` (no row was inserted by `worker_spawn` for frontier-rescue paths).

**Files:**
- Modify: `packages/swarm-core/src/ipc/types.ts` (new event `frontier_failed`)
- Modify: `packages/swarm-core/src/conductor/index.ts:174-179` (emit new event instead of/in addition to the existing `worker_failed`)
- Modify: `packages/swarm-core/src/persist/schema.ts` (add `session_errors` table)
- Modify: `packages/swarm-core/src/persist/store.ts` (DDL + `insertSessionError`)
- Modify: `packages/swarm-core/src/persist/bridge.ts` (handle new event)
- Modify: `packages/swarm-core/src/persist/bridge.test.ts` (new test)

- [ ] **Step 1: Add the `frontier_failed` event variant**

In `packages/swarm-core/src/ipc/types.ts`, add a new variant before `session_done`:

```ts
  | { type: "frontier_failed"; subtaskId: string; error: string }
```

- [ ] **Step 2: Emit `frontier_failed` from the conductor's `runFrontier` catch block**

In `packages/swarm-core/src/conductor/index.ts` at lines 174-179, change:

```ts
      } catch (err) {
        push({ type: "worker_failed", workerId: `frontier-${fsub.id}`, error: (err as Error).message });
        // Permanently fail the subtask. Without this, the dispatch loop
        // re-picks the same hard subtask immediately and re-throws, looping
        // hundreds of times per second.
        failed.add(fsub.id);
      } finally {
```

to:

```ts
      } catch (err) {
        push({ type: "frontier_failed", subtaskId: fsub.id, error: (err as Error).message });
        // Permanently fail the subtask. Without this, the dispatch loop
        // re-picks the same hard subtask immediately and re-throws, looping
        // hundreds of times per second.
        failed.add(fsub.id);
      } finally {
```

(The existing `worker_failed` with `workerId: "frontier-..."` was a hack that lost data — the bridge silently dropped it because there's no row in workers for frontier-* IDs.)

- [ ] **Step 3: Add the `session_errors` table to the schema**

In `packages/swarm-core/src/persist/schema.ts`, after the `workers` table definition, add:

```ts
export const sessionErrors = sqliteTable("session_errors", {
  id: text("id").primaryKey(),
  sessionId: text("session_id")
    .notNull()
    .references(() => sessions.id),
  source: text("source").notNull(),       // e.g. "frontier_executor"
  subtaskId: text("subtask_id"),
  message: text("message").notNull(),
  createdAt: integer("created_at").notNull()
});
```

- [ ] **Step 4: Add the raw DDL and method to `store.ts`**

In `packages/swarm-core/src/persist/store.ts`, find the multi-line SQL block with the workers `CREATE TABLE` and add another statement after it:

```sql
CREATE TABLE IF NOT EXISTS session_errors (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  source TEXT NOT NULL,
  subtask_id TEXT,
  message TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
```

Then extend the store interface (the `SwarmStore` type) with:

```ts
  insertSessionError(row: {
    id: string;
    sessionId: string;
    source: string;
    subtaskId: string | null;
    message: string;
    createdAt: number;
  }): Promise<void>;
```

And add the implementation in the returned object (mirroring the `insertWorker` style):

```ts
    async insertSessionError(row) {
      db.insert(sessionErrors).values(row).run();
    },
```

Don't forget to import `sessionErrors` from `./schema.ts` at the top of `store.ts`.

- [ ] **Step 5: Handle the new event in the bridge**

In `packages/swarm-core/src/persist/bridge.ts`, before the `session_done` case, add:

```ts
    case "frontier_failed":
      await store.insertSessionError({
        id: newId(),
        sessionId: ctx.sessionId,
        source: "frontier_executor",
        subtaskId: u.subtaskId,
        message: u.error.slice(0, 4096),
        createdAt: now
      });
      return;
```

You may need to import `newId` from `../id/ulid.ts` (check the existing imports — the bridge already uses `newId` in the worker_spawn case if my memory serves; if not, add the import).

Also update the documentation comment at the top of `applyUpdateToStore` to list the new event among the handled cases.

- [ ] **Step 6: Add a bridge test**

In `packages/swarm-core/src/persist/bridge.test.ts`, append:

```ts
test("bridge: frontier_failed inserts a row into session_errors", async () => {
  const store = openStore({ path: ":memory:" });
  const ctx = freshContext();
  await applyUpdateToStore(store, { type: "session_started", sessionId: ctx.sessionId, userTask: "x" }, ctx);
  await applyUpdateToStore(store, { type: "plan_ready", plan: [] }, ctx);
  await applyUpdateToStore(store, {
    type: "frontier_failed",
    subtaskId: "game-logic",
    error: "claude hit max_turns(8/8) before completing"
  }, ctx);
  const rows = store.db.all("SELECT source, subtask_id, message FROM session_errors") as Array<{ source: string; subtask_id: string; message: string }>;
  expect(rows.length).toBe(1);
  expect(rows[0].source).toBe("frontier_executor");
  expect(rows[0].subtask_id).toBe("game-logic");
  expect(rows[0].message).toContain("max_turns");
  store.close();
});
```

- [ ] **Step 7: Run the new test (and full suite for regressions)**

```powershell
cd C:\Users\posan\.gstack\projects\Newidea\opencode-Mutli-Model\packages\swarm-core
bun test src/persist/bridge.test.ts
bun test
```

Expected: new test passes, no regressions (full count should now be 100 + new tests from earlier tasks).

- [ ] **Step 8: Schema migration concern — older DB files**

The user's existing `sessions.db` was created before the `session_errors` table existed. The store DDL uses `CREATE TABLE IF NOT EXISTS`, so on next boot the table is added. Verify:

```powershell
cd C:\Users\posan\.gstack\projects\Newidea\opencode-Mutli-Model
bun -e "import { Database } from 'bun:sqlite'; const db = new Database('C:/Users/posan/.local/state/swarm/swarm/sessions.db'); console.log(db.query('SELECT name FROM sqlite_master WHERE type=\"table\"').all());"
```

Before this task lands: shows `sessions, turns, workers`. After this task lands AND a fresh `bun dev` session runs: shows `sessions, turns, workers, session_errors`. If `session_errors` doesn't appear post-boot, the DDL block isn't being executed on existing DBs — open `store.ts` and confirm `openStore` runs the full DDL block unconditionally (i.e., the `IF NOT EXISTS` is enough).

- [ ] **Step 9: Commit**

```powershell
git add packages/swarm-core/src/ipc/types.ts packages/swarm-core/src/conductor/index.ts packages/swarm-core/src/persist/schema.ts packages/swarm-core/src/persist/store.ts packages/swarm-core/src/persist/bridge.ts packages/swarm-core/src/persist/bridge.test.ts
git commit -m "swarm-core: persist frontier-executor failures in session_errors table"
```

- [ ] **Step 10: Verification — force a frontier failure and check the DB**

Temporarily edit `~/.local/state/swarm/swarm/config.json` to set `frontier.claudeModel: "nonexistent-model-xyz"` (forces claude to fail). Run `bun dev`, `/swarm`, `make me a snake game`. Wait for session_done.

Then:

```powershell
bun -e "import { Database } from 'bun:sqlite'; const db = new Database('C:/Users/posan/.local/state/swarm/swarm/sessions.db', { readonly: true }); const last = db.query('SELECT id FROM sessions ORDER BY started_at DESC LIMIT 1').get(); console.log(db.query('SELECT source, subtask_id, substr(message,1,200) AS message FROM session_errors WHERE session_id=?').all(last.id));"
```

Expected: at least one row showing the frontier failure with the actual claude error message. Restore `claudeModel: "sonnet"` in the config when done.

---

## Self-review checklist (read before claiming the plan is done)

1. **Spec coverage:** Five failure points → five task headers → ✓
2. **Type consistency:**
   - `Update` adds `frontier_rescued` (Task 4) and `frontier_failed` (Task 5); fields used consistently across emitter, bridge, sidebar
   - `session_done` payload extension (Task 3) matches between conductor emit site and the new test assertions
   - `WorkerTile.rescuedBy?: { cli: string; model: string }` (Task 4) matches the event payload exactly
3. **Placeholders:** none — every code block is concrete; the only "adapt to file's conventions" notes are for stub helper names that vary by existing test file (acceptable since the engineer reads the existing test for the pattern)
4. **Verification gates:** every task has an explicit verification step beyond unit tests:
   - Task 1: manual TUI smoke
   - Task 2: real snake-game re-run + DB inspection
   - Task 3: live event observation in the plugin log
   - Task 4: real snake-game with sidebar inspection (or forced-fail scenario)
   - Task 5: forced-fail scenario + DB inspection

---

## Roll-back contract

If any task's verification step fails:

1. STOP — do not proceed to the next task
2. `git reset --hard HEAD~1` to undo the commit for the failing task only
3. Re-open systematic-debugging and re-investigate that specific task's root cause
4. Do not blame the next task; cascade failures imply the prior fix didn't actually fix
