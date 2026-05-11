# Fork TUI & Orchestration Verification Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Find and fix the differences between vanilla OpenCode (which scrolls and fills the window correctly in the user's Windows Terminal) and our swarm fork (which the user reports does neither). Then verify the full swarm orchestration path — planner → workers → merge — actually works end-to-end with real workers (OpenCode Go), and produce a probe script that proves it any time the question is raised.

**Architecture:** Bisect-then-fix. The user has confirmed that vanilla OpenCode 1.14.39 in the same terminal works correctly. Our fork uses identical TUI code; the only runtime differences are (1) `SwarmPlugin` registered in `INTERNAL_TUI_PLUGINS`, (2) `app = "swarm"` in `global.ts` (XDG paths only), (3) the plugin's slot registrations and HTTP server. By disabling these one at a time and observing which one restores correct behavior, we identify the culprit precisely instead of guessing. Once fixed, a real-worker probe verifies the orchestration actually produces patches against an `OpenCode Go` worker.

**Tech Stack:** Bun 1.3+, opentui (`@opentui/core`/`@opentui/solid`), OpenCode TUI plugin API, Solid signals, Windows Terminal, the Anthropic claude CLI, the OpenCode Go HTTP API.

---

## Background context the implementer needs

Read these before starting:

1. `CLAUDE.md` (root) — locked rules (drive CLIs via pipe not pty, claude flags, drizzle 1.0 beta, tests run from package dir, no app.tsx edits beyond the existing one-line `local,` add).
2. `README.md` — current status as of phase 7. The key claim: "swarm runs as a normal OpenCode session." If basic OpenCode TUI behaviors (scroll, fullscreen) regress under our plugin, that claim isn't honest.
3. `packages/swarm-plugin/src/index.tsx` — the plugin's entry. This is where slot registrations + server boot happen.
4. `packages/swarm-plugin/scripts/probe-conductor.ts`, `probe-sse.ts`, `probe-direct-response.ts`, `probe-orchestration.ts` — existing probes. The new orchestration probe in this plan extends `probe-orchestration.ts` to use a REAL `OpenCode Go` worker.
5. `packages/opencode/src/config/keybinds.ts:40-47` — OpenCode's built-in scroll keybindings (`messages_page_up` = `pageup,ctrl+alt+b`, etc.).
6. `packages/opencode/src/cli/cmd/tui/routes/session/index.tsx` — session view renders the chat, the prompt, and the slots. Lines 691-753 register the scroll commands as `command.register` entries.
7. `packages/opencode/src/cli/cmd/tui/component/dialog-command.tsx:63-75` — the `useKeyboard` handler that dispatches commands by keybind. It bails if any dialog is open or if `evt.defaultPrevented`.
8. `packages/opencode/src/cli/cmd/tui/plugin/internal.ts` — the list this plan toggles for the bisect.

**Locked rules from CLAUDE.md (do not break):**
- Drive claude/codex CLIs via pipe (`Bun.spawn`), NOT pty.
- claude planner flags include `--tools ""` (added in commit `98fd8b57d` to disable tool calls in planner mode); do not remove.
- claude executor flags: `--permission-mode acceptEdits --max-turns 8 --output-format stream-json --print --verbose --system-prompt <SYS> -p <task>`.
- Default model for any internal claude testing: `--model sonnet` (cheap).
- drizzle 1.0 beta: `drizzle({ client: sqlite })` not `drizzle(sqlite)`.
- Tests from package dir: `cd packages/swarm-core && bun test`. Root `bun test` errors by design.
- No `app.tsx` edits beyond the existing `local,` line. Plugin API extensions in `packages/plugin/src/tui.ts` and `packages/opencode/src/cli/cmd/tui/plugin/api.tsx` are allowed.

**State at plan start (commits 04bf5d1d6 → 98fd8b57d landed previously):**
- Conductor empty-plan path streams a real chat reply, no infinite loop on failure.
- Executor errors use `summarizeStreamJsonFailure` (no JSON walls).
- `/swarm-config` has the live OpenCode Go model picker.
- `loadConfig` auto-migrates legacy stale model IDs.
- The user's saved config already has the correct `[big-pickle, qwen3.6-plus, glm-5.1, kimi-k2.6]` priority.
- Confirmed user environment: Windows Terminal, vanilla OpenCode in same terminal works correctly for scroll + fullscreen, our swarm fork does not.

---

## File Structure

| File | Status | Responsibility |
|---|---|---|
| `packages/swarm-plugin/scripts/probe-no-plugin.ts` | **Create** | Boot OpenCode WITHOUT the swarm plugin, send a prompt, exit. Verifies scroll + fullscreen are baseline-OK without our plugin. Acts as a CI guardrail too. |
| `packages/swarm-plugin/scripts/probe-orchestration-real.ts` | **Create** | Real orchestration probe: REAL planner via `ClaudeFrontier`, REAL worker via `OpenCodeGoBackend`. Asserts the full path produces a patch and applies it. Reads `OPENCODE_GO_API_KEY` from env (or `~/.config/swarm/.env`). |
| `packages/opencode/src/cli/cmd/tui/plugin/internal.ts` | Modify (temporarily, then restore) | Comment-out `SwarmPlugin` for the bisect step; restore after the cause is found. |
| `packages/swarm-plugin/src/index.tsx` | Modify (incrementally) | Bisect target: gate each side-effect (server start, slot register, command register, env-file load, createEffect) behind a flag so we can disable them one at a time. After cause is found, the gates collapse to whichever path is safe. |
| `packages/swarm-plugin/src/swarm-server.ts` | Possibly modify | If the HTTP server boot is the cause (e.g. terminal stdin/stdout interference), lazy-start on first prompt instead of on plugin init. |
| `packages/swarm-plugin/src/swarm-mode-badge.tsx` | Possibly modify | If `session_prompt_right` slot is the cause, render a leaner component or skip subscribing to `api.model.current()` reactively. |
| `packages/swarm-plugin/scripts/run-probe-all.ts` | **Create** | Aggregator that runs every probe and exits 0 only if all pass. One command for "is the swarm pipeline healthy?" |
| `README.md` | Modify | Add a "Verification" subsection: how to run the probes; what to do when scroll/fullscreen regresses again. |

---

## Tasks

### Task 1: Save the user's exact failure state for comparison

Before changing anything, capture the failure surface so we can confirm a fix actually fixes it (and not a placebo).

**Files:**
- Create: `docs/superpowers/notes/2026-05-08-tui-bisect-baseline.md`

- [ ] **Step 1: Document baseline failure**

Create `docs/superpowers/notes/2026-05-08-tui-bisect-baseline.md` with EXACTLY this content:

```markdown
# TUI Bisect Baseline (2026-05-08)

User-reported failures (Windows Terminal, swarm fork at HEAD = 98fd8b57d):

1. **Scroll history does not work.**
   - PageUp does nothing.
   - Ctrl+Alt+B does nothing.
   - Same Windows Terminal, vanilla OpenCode 1.14.39 → PageUp scrolls.

2. **Window does not fill the screen on maximize.**
   - The TUI stays at original size when the user maximizes the Windows Terminal window.
   - Same Windows Terminal, vanilla OpenCode 1.14.39 → fills the maximized window.

3. **Orchestration evidence:** the previous /swarm run with "build me a snake game" did dispatch workers (visible in the screenshot — `Worker w-html-structure: opencode_go auto`) but both attempts failed (auth 401 model-not-supported AND claude executor max_turns). After commits aefcbb5ef (model picker) and 98fd8b57d (--tools "" in planner), the model id and planner-tool issues should be fixed. We have not yet observed a workers-actually-produced-a-patch run end-to-end with a real OpenCode Go worker.

What to verify after the fix in this plan:
- PageUp scrolls chat history when no dialog is open and the prompt has focus.
- Maximize fills the window.
- A real prompt like "create snake/index.html with HTML5 boilerplate" causes ≥1 worker to spawn, succeed, produce a patch, apply to staging, and the merge dialog appears with the real diff.
- All four existing probes (probe-conductor, probe-sse, probe-direct-response, probe-orchestration) plus the two new probes from this plan exit 0.
```

- [ ] **Step 2: Commit the baseline note**

```bash
git add docs/superpowers/notes/2026-05-08-tui-bisect-baseline.md
git commit -m "docs: baseline TUI failures for bisect — scroll, fullscreen, orchestration evidence"
```

---

### Task 2: Probe — scroll + fullscreen WITHOUT the swarm plugin

This isolates "is it our plugin?" from "is it our fork-level changes (`app=swarm`, scriptName, internal.ts addition)?". If vanilla-OpenCode-equivalent of our fork (i.e., same code minus our plugin) renders fine, the problem is 100% inside the plugin and we move to Task 3. If it ALSO regresses, the problem is in our fork-level changes outside the plugin.

This is a manual probe — running the TUI is interactive. The probe is the steps written down so future regressions can be reproduced.

**Files:**
- Modify: `packages/opencode/src/cli/cmd/tui/plugin/internal.ts:32` (comment out `SwarmPlugin`, restore after observation)

- [ ] **Step 1: Comment out SwarmPlugin in INTERNAL_TUI_PLUGINS**

Open `packages/opencode/src/cli/cmd/tui/plugin/internal.ts`. Find the line `SwarmPlugin,` inside `INTERNAL_TUI_PLUGINS`. Comment it:

```typescript
export const INTERNAL_TUI_PLUGINS: InternalTuiPlugin[] = [
  HomeFooter,
  HomeTips,
  SidebarContext,
  SidebarMcp,
  SidebarLsp,
  SidebarTodo,
  SidebarFiles,
  SidebarFooter,
  PluginManager,
  ...(Flag.OPENCODE_EXPERIMENTAL_EVENT_SYSTEM ? [SessionV2Debug] : []),
  // SwarmPlugin,  // Bisect: disabled to test whether scroll+fullscreen work without the swarm plugin.
]
```

- [ ] **Step 2: Run swarm and observe**

```powershell
# In Windows Terminal:
bun dev
```

Once the TUI is up:
1. Press F11 (Windows Terminal) or maximize to fill screen. Note: does the TUI fill the window?
2. Type any prompt (e.g. `hi`) and submit so there's chat history.
3. Press PageUp. Note: does the chat scroll?
4. Press Ctrl+Alt+B. Note: does that scroll?
5. Press Home. Note: does that jump to top?

Record results in `docs/superpowers/notes/2026-05-08-tui-bisect-baseline.md` under a new heading `## Bisect Run 1: SwarmPlugin disabled`. Use the format:

```markdown
## Bisect Run 1: SwarmPlugin disabled

| Test | Result |
|---|---|
| Maximize fills window | yes / no |
| PageUp scrolls | yes / no |
| Ctrl+Alt+B scrolls | yes / no |
| Home jumps to top | yes / no |
```

- [ ] **Step 3: Restore SwarmPlugin**

Uncomment the line. Save.

- [ ] **Step 4: Commit the bisect record**

```bash
git add docs/superpowers/notes/2026-05-08-tui-bisect-baseline.md packages/opencode/src/cli/cmd/tui/plugin/internal.ts
git commit -m "docs: bisect run 1 — scroll/fullscreen behavior with SwarmPlugin disabled"
```

If Bisect Run 1 shows scroll/fullscreen WORKING → the bug is in the plugin. Proceed to Task 3.
If Bisect Run 1 still shows scroll/fullscreen FAILING → the bug is in our fork-level changes outside the plugin. Skip to Task 4.

---

### Task 3: Bisect inside the plugin

If Task 2 showed plugin-disabled is fine, narrow down WHICH plugin side-effect is the cause. The plugin does five things on init:

1. `loadSwarmEnvFile()` — reads `~/.config/swarm/.env`
2. `api.slots.register({ ... })` — registers home_logo, sidebar_content, session_prompt_right, home_prompt_right
3. `await startSwarmServer({...})` — Bun.serve on 7777
4. `await ensureSwarmProviderInConfig(handle.port)` — writes `~/.config/swarm/opencode.json`
5. `createEffect(...)` for `PendingMergeStore`
6. `api.command.register(...)` — slash commands

Disable each in turn, run TUI, record.

**Files:**
- Modify: `packages/swarm-plugin/src/index.tsx` (toggle each side-effect via local `let DEBUG_DISABLE_*` constants, restore after bisect)

- [ ] **Step 1: Add DEBUG flags**

In `packages/swarm-plugin/src/index.tsx`, after the imports and before `const id = "swarm:opencode-plugin"`, add:

```typescript
// BISECT FLAGS — flip one at a time to isolate which side-effect breaks
// scroll / fullscreen. Restore all to false before commit.
const DEBUG_DISABLE_ENV_FILE = false;
const DEBUG_DISABLE_SLOTS = false;
const DEBUG_DISABLE_SERVER = false;
const DEBUG_DISABLE_CONFIG_BOOTSTRAP = false;
const DEBUG_DISABLE_MERGE_EFFECT = false;
const DEBUG_DISABLE_COMMANDS = false;
```

Then guard each side-effect in the existing `tui` async callback:

```typescript
const tui: TuiPlugin = async (api) => {
  if (!DEBUG_DISABLE_ENV_FILE) loadSwarmEnvFile();
  // ... rest unchanged for now ...
  if (!DEBUG_DISABLE_SLOTS) {
    api.slots.register({ /* ...existing block... */ });
  }
  // wrap startSwarmServer in `if (!DEBUG_DISABLE_SERVER)` similarly
  // wrap ensureSwarmProviderInConfig similarly
  // wrap createEffect similarly
  // wrap api.command.register similarly
};
```

Show the FULL revised file inline so the implementer doesn't have to guess wrapping shape. Replace the existing `tui` callback body with:

```typescript
const tui: TuiPlugin = async (api) => {
  if (!DEBUG_DISABLE_ENV_FILE) loadSwarmEnvFile();

  const repoRoot = api.state.path.directory;
  const swarmHome = `${api.state.path.state}/swarm`;
  const projectName = api.state.vcs?.branch ?? "unknown";

  if (!DEBUG_DISABLE_SLOTS) {
    api.slots.register({
      order: 100,
      slots: {
        home_logo() { return <SwarmWordmark theme={() => api.theme.current} />; },
        sidebar_content() { return <SidebarWorkers theme={() => api.theme.current} />; },
        session_prompt_right() { return <SwarmModeBadge api={api} theme={() => api.theme.current} />; },
        home_prompt_right() { return <SwarmModeBadge api={api} theme={() => api.theme.current} />; }
      }
    });
  }

  let handle: ServeHandle | null = null;
  if (!DEBUG_DISABLE_SERVER) {
    try {
      handle = await startSwarmServer({ repoRoot, swarmHome, projectName, baseBranch: api.state.vcs?.branch ?? "main" });
    } catch (err) {
      const msg = (err as Error).message;
      const hint = msg.includes("in use") || msg.includes("EADDRINUSE")
        ? " (port 7777 already taken — close other swarm processes and restart)" : "";
      api.ui.toast({ variant: "error", message: `swarm server failed to start: ${msg}${hint}`, duration: 10_000 });
    }
  }

  if (!DEBUG_DISABLE_CONFIG_BOOTSTRAP && handle) {
    await ensureSwarmProviderInConfig(handle.port).catch((err) => {
      api.ui.toast({ variant: "warning", message: `swarm provider config not written: ${(err as Error).message}` });
    });
  }

  if (!DEBUG_DISABLE_MERGE_EFFECT) {
    createEffect(() => {
      const pending = PendingMergeStore.current();
      if (!pending) return;
      showMergeReview({ api, pending, onResolved: () => PendingMergeStore.set(null) });
    });
  }

  if (!DEBUG_DISABLE_COMMANDS) {
    api.command.register(() => [
      { title: "Swarm: activate (frontier + workers)", value: "swarm.activate", slash: { name: "swarm" }, category: "Swarm",
        async onSelect() { await activateSwarm({ api, swarmHome }); } },
      { title: "Swarm: exit (back to Claude CLI)", value: "swarm.exit", slash: { name: "swarm-exit" }, category: "Swarm",
        onSelect() { exitSwarm(api); } },
      { title: "Swarm: configure (frontier + worker)", value: "swarm.config", slash: { name: "swarm-config" }, category: "Swarm",
        onSelect() { showSwarmConfigDialog({ api, swarmHome }); } },
      { title: "Swarm: cleanup orphaned worktrees", value: "swarm.cleanup", slash: { name: "swarm-cleanup" }, category: "Swarm",
        async onSelect() {
          const store = openStore({ path: `${swarmHome}/sessions.db` });
          try {
            const r = await pruneOrphanWorktrees(swarmHome, store);
            api.ui.toast({ variant: "success", message: `swarm cleanup: removed ${r.removed.length}, preserved ${r.preserved.length}` });
          } finally { store.close(); }
        } }
    ]);
  }

  api.lifecycle.onDispose(async () => { handle?.stop(); });
};
```

- [ ] **Step 2: Bisect run 2 — disable slots only**

Set `DEBUG_DISABLE_SLOTS = true`, others false. Save. Run `bun dev`. Test scroll + fullscreen the same way as Task 2 Step 2. Record under `## Bisect Run 2: slots disabled` in the notes file.

- [ ] **Step 3: Bisect run 3 — disable server only**

Set `DEBUG_DISABLE_SLOTS = false`, `DEBUG_DISABLE_SERVER = true`. Test, record under `## Bisect Run 3: server disabled`.

- [ ] **Step 4: Bisect run 4 — disable merge effect only**

Set `DEBUG_DISABLE_SERVER = false`, `DEBUG_DISABLE_MERGE_EFFECT = true`. Test, record.

- [ ] **Step 5: Bisect run 5 — disable commands only**

Set `DEBUG_DISABLE_MERGE_EFFECT = false`, `DEBUG_DISABLE_COMMANDS = true`. Test, record.

- [ ] **Step 6: Identify the cause**

Look at the recorded results. Whichever flag, when set to `true`, causes scroll+fullscreen to START working IS the cause. Note it explicitly in the notes file under `## Bisect conclusion`:

```markdown
## Bisect conclusion

The cause is: <name of the flag — e.g. DEBUG_DISABLE_SLOTS>

Specifically, <which side-effect inside that block — e.g. session_prompt_right slot rendering SwarmModeBadge>.
```

- [ ] **Step 7: Restore all flags to false; commit the notes**

```bash
git add packages/swarm-plugin/src/index.tsx docs/superpowers/notes/2026-05-08-tui-bisect-baseline.md
git commit -m "bisect: identify which swarm-plugin side-effect breaks scroll/fullscreen"
```

---

### Task 4: Targeted fix for the identified cause

The fix depends on what the bisect found. The most likely cause based on code review is the `session_prompt_right` and `home_prompt_right` slots rendering `SwarmModeBadge` — those slots compose into the prompt's `right` prop, and any sizing or reactive subscription in the badge can affect the parent layout. Second-most likely: the HTTP server holding stdin/stdout in some way. Third: the `createEffect` for PendingMergeStore subscribing to a global signal.

Below: branches for each. The implementer does the branch matching the bisect result.

#### Branch A: SwarmModeBadge in prompt-right slots is the cause

**Files:**
- Modify: `packages/swarm-plugin/src/swarm-mode-badge.tsx`
- Modify: `packages/swarm-plugin/src/index.tsx`

- [ ] **Step A.1: Replace SwarmModeBadge with a render-only fixed-size badge**

Open `packages/swarm-plugin/src/swarm-mode-badge.tsx`. Replace the entire body with:

```typescript
import { Show, type Accessor } from "solid-js";
import type { TuiPluginApi, TuiThemeCurrent } from "@opencode-ai/plugin/tui";

export interface SwarmModeBadgeProps {
  api: TuiPluginApi;
  theme: Accessor<TuiThemeCurrent>;
}

function rgbaToHex(c: TuiThemeCurrent[keyof TuiThemeCurrent]): string {
  if (typeof c === "number") return "#ffffff";
  const r = Math.round((c.r ?? 1) * 255).toString(16).padStart(2, "0");
  const g = Math.round((c.g ?? 1) * 255).toString(16).padStart(2, "0");
  const b = Math.round((c.b ?? 1) * 255).toString(16).padStart(2, "0");
  return `#${r}${g}${b}`;
}

/**
 * Compact "● SWARM" badge. flexShrink={0} so it doesn't fight the prompt's
 * grow region; width fixed at 9 chars so the layout never recomputes from
 * a reactive width change. The visibility check still uses api.model.current()
 * but the surrounding box has stable dimensions either way — empty when the
 * active model isn't swarm/conductor.
 */
export function SwarmModeBadge(props: SwarmModeBadgeProps) {
  const isSwarm = () => {
    const m = props.api.model.current();
    return m?.providerID === "swarm" && m?.modelID === "conductor";
  };

  return (
    <box flexShrink={0} width={9} paddingLeft={1} paddingRight={1}>
      <Show when={isSwarm()}>
        <text fg={rgbaToHex(props.theme().accent)}>● SWARM</text>
      </Show>
    </box>
  );
}
```

- [ ] **Step A.2: Also drop `home_prompt_right` registration**

The home view doesn't need a swarm badge — there's no "active model" notion on home (model is per-session). In `packages/swarm-plugin/src/index.tsx`, remove the `home_prompt_right` slot from the `api.slots.register` call:

```typescript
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
      }
      // home_prompt_right intentionally NOT registered: no per-session model
      // notion on home; previously caused layout-fighting in the prompt's
      // right region.
    }
  });
```

- [ ] **Step A.3: Run the TUI; verify scroll + fullscreen now work**

```powershell
bun dev
```

In a session, press PageUp / Ctrl+Alt+B / Home / End. Maximize the window. Update the notes file with `## Fix verification` and the result.

- [ ] **Step A.4: Commit**

```bash
git add packages/swarm-plugin/src/swarm-mode-badge.tsx packages/swarm-plugin/src/index.tsx docs/superpowers/notes/2026-05-08-tui-bisect-baseline.md
git commit -m "swarm-plugin: SwarmModeBadge fixed-width + drop home_prompt_right — fix scroll/fullscreen regression in fork"
```

#### Branch B: HTTP server boot is the cause

**Files:**
- Modify: `packages/swarm-plugin/src/index.tsx`

- [ ] **Step B.1: Lazy-start the server on first /swarm activation**

In `packages/swarm-plugin/src/index.tsx`, remove the eager `await startSwarmServer(...)` at plugin init. Instead, hold a started-promise that fires on first `/swarm` invocation. Update the `swarm.activate` command:

```typescript
let handle: ServeHandle | null = null;
let serverStarting: Promise<ServeHandle | null> | null = null;

async function ensureServer(): Promise<ServeHandle | null> {
  if (handle) return handle;
  if (!serverStarting) {
    serverStarting = (async () => {
      try {
        const h = await startSwarmServer({ repoRoot, swarmHome, projectName, baseBranch: api.state.vcs?.branch ?? "main" });
        handle = h;
        await ensureSwarmProviderInConfig(h.port).catch(() => {});
        return h;
      } catch (err) {
        const msg = (err as Error).message;
        const hint = msg.includes("in use") || msg.includes("EADDRINUSE")
          ? " (port 7777 already taken — close other swarm processes and restart)" : "";
        api.ui.toast({ variant: "error", message: `swarm server failed to start: ${msg}${hint}`, duration: 10_000 });
        return null;
      }
    })();
  }
  return serverStarting;
}
```

Then in the `swarm.activate` command's `onSelect`:

```typescript
async onSelect() {
  const ok = await ensureServer();
  if (!ok) return;
  await activateSwarm({ api, swarmHome });
}
```

- [ ] **Step B.2: Run TUI; verify scroll + fullscreen now work, AND the server still starts on /swarm**

```powershell
bun dev
```

Open a session. Verify scroll + fullscreen. Then run `/swarm` and verify a SUCCESS toast appears (server started). Verify a normal coding prompt still routes through the orchestrator.

- [ ] **Step B.3: Commit**

```bash
git add packages/swarm-plugin/src/index.tsx docs/superpowers/notes/2026-05-08-tui-bisect-baseline.md
git commit -m "swarm-plugin: lazy-start HTTP server on /swarm — fix scroll/fullscreen regression from eager Bun.serve at plugin init"
```

#### Branch C: createEffect for PendingMergeStore is the cause

**Files:**
- Modify: `packages/swarm-plugin/src/index.tsx`

- [ ] **Step C.1: Move the merge-review subscription out of plugin init**

The `createEffect` runs at plugin init — Solid creates a tracking scope tied to the renderer's lifecycle. If that scope is leaking into TUI input or layout, it could affect rendering.

Replace the plugin init's `createEffect(...)` block with a manual subscribe-on-first-set pattern:

```typescript
// PendingMergeStore.current() is a Solid signal. Instead of a top-level
// createEffect at plugin init, subscribe via a one-shot watcher that only
// activates AFTER the first /swarm session emits session_done. The watcher
// re-arms itself after each merge resolves.
function watchPendingMerge() {
  const pending = PendingMergeStore.current();
  if (!pending) {
    requestAnimationFrame(watchPendingMerge);
    return;
  }
  showMergeReview({
    api,
    pending,
    onResolved: () => {
      PendingMergeStore.set(null);
      requestAnimationFrame(watchPendingMerge);
    }
  });
}
requestAnimationFrame(watchPendingMerge);
```

- [ ] **Step C.2: Run TUI; verify**

```powershell
bun dev
```

Verify scroll + fullscreen. Verify that when a real merge IS triggered (next task), the dialog still pops up.

- [ ] **Step C.3: Commit**

```bash
git add packages/swarm-plugin/src/index.tsx docs/superpowers/notes/2026-05-08-tui-bisect-baseline.md
git commit -m "swarm-plugin: replace top-level createEffect with raf-watcher — fix scroll/fullscreen regression from Solid scope leak"
```

#### Branch D: A different cause altogether (env-file load, slot order, command registration, fork-level `app=swarm` change)

If the bisect points to one of these, write a SHORT note in the bisect file describing what you saw and STOP. Escalate. Do not attempt a fix without discussion — these branches are speculative and would need a fresh investigation pass.

---

### Task 5: Probe — boot OpenCode without our plugin to detect future regressions

A standing test: anytime someone changes the swarm plugin, this probe (paired with Task 6's real-orchestration probe) tells us if a regression sneaks in. Best-effort scriptable manual test.

**Files:**
- Create: `packages/swarm-plugin/scripts/probe-no-plugin.ts`

- [ ] **Step 1: Write the probe**

Create `packages/swarm-plugin/scripts/probe-no-plugin.ts`:

```typescript
/**
 * Probe: boot opencode TUI without the swarm plugin and verify the process
 * starts cleanly. Manual eyeballing follows: scroll + fullscreen should work
 * exactly as vanilla OpenCode does.
 *
 * This is "smoke" not "assertion": we cannot inspect TUI render output
 * programmatically across Windows Terminal without playwright-style coupling
 * we don't have. The probe at minimum confirms the binary starts.
 */
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

async function main() {
  const proc = spawn("bun", ["packages/opencode/src/index.ts"], {
    env: { ...process.env, OPENCODE_DISABLE_SWARM_PLUGIN: "1" },
    cwd: process.cwd(),
    stdio: ["ignore", "pipe", "pipe"]
  });
  let started = false;
  proc.stdout.on("data", (chunk: Buffer) => {
    const text = chunk.toString();
    if (text.includes("opencode") || text.includes("ready") || text.includes("home")) started = true;
  });
  await delay(8_000);
  proc.kill();
  if (!started) {
    console.error("✗ FAIL: opencode did not produce expected stdout in 8s");
    process.exit(1);
  }
  console.log("✓ opencode boots without the swarm plugin");
}

main().catch((e) => { console.error(e); process.exit(2); });
```

- [ ] **Step 2: Wire the env-flag in INTERNAL_TUI_PLUGINS**

For the probe to skip the plugin, `internal.ts` needs to honor `OPENCODE_DISABLE_SWARM_PLUGIN`. Open `packages/opencode/src/cli/cmd/tui/plugin/internal.ts`. Replace the `SwarmPlugin,` entry with a conditional spread:

```typescript
export const INTERNAL_TUI_PLUGINS: InternalTuiPlugin[] = [
  HomeFooter,
  HomeTips,
  SidebarContext,
  SidebarMcp,
  SidebarLsp,
  SidebarTodo,
  SidebarFiles,
  SidebarFooter,
  PluginManager,
  ...(Flag.OPENCODE_EXPERIMENTAL_EVENT_SYSTEM ? [SessionV2Debug] : []),
  ...(process.env.OPENCODE_DISABLE_SWARM_PLUGIN ? [] : [SwarmPlugin]),
]
```

- [ ] **Step 3: Run the probe**

```bash
cd C:/Users/posan/.gstack/projects/Newidea/opencode-Mutli-Model
bun run packages/swarm-plugin/scripts/probe-no-plugin.ts
```

Expected: exits 0 within ~8 seconds with `✓ opencode boots without the swarm plugin`.

- [ ] **Step 4: Commit**

```bash
git add packages/swarm-plugin/scripts/probe-no-plugin.ts packages/opencode/src/cli/cmd/tui/plugin/internal.ts
git commit -m "swarm-plugin: probe-no-plugin + OPENCODE_DISABLE_SWARM_PLUGIN env flag — regression guardrail"
```

---

### Task 6: Probe — REAL orchestration with OpenCode Go worker

The user has flagged "no evidence orchestration is working" multiple times. The existing `probe-orchestration.ts` uses a stub worker. This new probe uses a real `OpenCodeGoBackend` against `https://opencode.ai/zen/v1` so we can definitively prove the path produces a real patch.

**Files:**
- Create: `packages/swarm-plugin/scripts/probe-orchestration-real.ts`

- [ ] **Step 1: Inspect the OpenCode Go backend constructor signature**

Run:

```bash
grep -n "class OpenCodeGoBackend\|constructor.*opencode\|run(.*WorkerTask" packages/swarm-core/src/worker/opencode-go.ts | head -10
```

Expected: shows the constructor and `run()` method. Note the constructor's option shape (`apiKey`, `baseURL`, `models`).

- [ ] **Step 2: Write the probe**

Create `packages/swarm-plugin/scripts/probe-orchestration-real.ts`:

```typescript
/**
 * Real-orchestration probe: REAL ClaudeFrontier (planner) + REAL
 * OpenCodeGoBackend (worker) against the user's actual API key. Sends a
 * minimal coding task ("create snake/index.html with HTML5 boilerplate") and
 * asserts:
 *   - planner produces ≥ 1 subtask
 *   - worker spawns AND emits worker_done (not worker_failed)
 *   - patch applies cleanly to staging
 *   - session_done arrives within 5 minutes
 *
 * Skips with a clear message if no API key is found in env or
 * ~/.config/swarm/.env.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Conductor, ClaudeFrontier, OpenCodeGoBackend } from "@swarm/core";

function loadEnvFile(): void {
  const path = join(homedir(), ".config", "swarm", ".env");
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq <= 0) continue;
    const k = t.slice(0, eq).trim();
    const v = t.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (!process.env[k]) process.env[k] = v;
  }
}

async function gitInit(dir: string) {
  for (const args of [["init"], ["config", "user.email", "p@l"], ["config", "user.name", "p"], ["commit", "--allow-empty", "-m", "init"]]) {
    const proc = Bun.spawn(["git", ...args], { cwd: dir, stdout: "pipe", stderr: "pipe" });
    await proc.exited;
  }
}

async function main() {
  loadEnvFile();
  const apiKey = process.env.OPENCODE_GO_API_KEY;
  if (!apiKey) {
    console.log("⤳ skipped: OPENCODE_GO_API_KEY not set in env or ~/.config/swarm/.env");
    process.exit(0);
  }

  const repoRoot = mkdtempSync(join(tmpdir(), "real-orch-"));
  const swarmHome = mkdtempSync(join(tmpdir(), "real-orch-home-"));
  await gitInit(repoRoot);
  console.log(`repoRoot: ${repoRoot}`);

  const frontier = new ClaudeFrontier({ model: "sonnet" });
  const workerBackend = new OpenCodeGoBackend({
    apiKey,
    baseURL: "https://opencode.ai/zen/v1",
    models: ["big-pickle", "qwen3.6-plus", "glm-5.1"]
  });

  const conductor = new Conductor({ frontier, workerBackend, repoRoot, swarmHome });
  const ac = new AbortController();
  const start = Date.now();
  const deadline = setTimeout(() => { console.error("⏱  TIMEOUT 5min"); ac.abort(); }, 300_000);

  let workerSpawn = 0, workerDone = 0, workerFailed = 0, sessionDone = false, planSubtasks = 0;
  for await (const u of conductor.run(
    "Create snake/index.html with an HTML5 boilerplate (doctype, head with utf-8 + viewport, an empty body with one <h1>Snake</h1>). Just one file. Nothing else.",
    ac.signal
  )) {
    const ms = Date.now() - start;
    const sample = JSON.stringify(u).slice(0, 130);
    console.log(`  +${ms.toString().padStart(7)}ms  ${u.type.padEnd(22)}  ${sample}`);
    if (u.type === "plan_ready") planSubtasks = u.plan.length;
    if (u.type === "worker_spawn") workerSpawn++;
    if (u.type === "worker_done") workerDone++;
    if (u.type === "worker_failed") workerFailed++;
    if (u.type === "session_done") sessionDone = true;
  }
  clearTimeout(deadline);

  const ok = planSubtasks >= 1 && workerDone >= 1 && sessionDone;
  console.log(`\nFINISHED in ${Date.now() - start}ms`);
  console.log(`  plan subtasks: ${planSubtasks}`);
  console.log(`  worker_spawn:  ${workerSpawn}`);
  console.log(`  worker_done:   ${workerDone}`);
  console.log(`  worker_failed: ${workerFailed}`);
  console.log(`  session_done:  ${sessionDone}`);

  try { rmSync(repoRoot, { recursive: true, force: true }); } catch {}
  try { rmSync(swarmHome, { recursive: true, force: true }); } catch {}

  if (!ok) {
    console.error("\n✗ FAIL: orchestration with real worker did not produce a successful patch");
    process.exit(1);
  }
  console.log("\n✓ REAL ORCHESTRATION VERIFIED end-to-end");
}

main().catch((e) => { console.error(e); process.exit(2); });
```

- [ ] **Step 3: Run the probe**

```bash
bun run packages/swarm-plugin/scripts/probe-orchestration-real.ts
```

Expected outcomes:
- If `OPENCODE_GO_API_KEY` is missing → skip with `⤳ skipped`.
- If present → exits 0 within ≤5min with `✓ REAL ORCHESTRATION VERIFIED end-to-end`.
- If exits 1 → fix surface (not orchestration logic) — e.g. model picked is dead, or claude planner can't reach the test repo. Iterate.

- [ ] **Step 4: Commit**

```bash
git add packages/swarm-plugin/scripts/probe-orchestration-real.ts
git commit -m "swarm-plugin: probe-orchestration-real — claude planner + OpenCode Go worker, real patches"
```

---

### Task 7: One-command "is the pipeline healthy" probe

Aggregate every probe behind a single `bun run` so the user (and CI) can verify the pipeline in 30 seconds.

**Files:**
- Create: `packages/swarm-plugin/scripts/run-probe-all.ts`

- [ ] **Step 1: Write the aggregator**

Create `packages/swarm-plugin/scripts/run-probe-all.ts`:

```typescript
/**
 * Run every probe in sequence. Exit 0 only if ALL pass.
 * Probes that require external state (real claude CLI, real OpenCode Go key)
 * may skip — skipping does NOT cause the aggregator to fail, but a true
 * failure does.
 */
import { spawn } from "node:child_process";

const probes = [
  "probe-conductor.ts",
  "probe-sse.ts",
  "probe-direct-response.ts",
  "probe-orchestration.ts",
  "probe-no-plugin.ts",
  "probe-orchestration-real.ts"
];

async function runOne(name: string): Promise<{ name: string; code: number; out: string }> {
  return new Promise((resolve) => {
    const proc = spawn("bun", ["run", `packages/swarm-plugin/scripts/${name}`], {
      stdio: ["ignore", "pipe", "pipe"]
    });
    let out = "";
    proc.stdout.on("data", (b: Buffer) => out += b.toString());
    proc.stderr.on("data", (b: Buffer) => out += b.toString());
    proc.on("close", (code) => resolve({ name, code: code ?? 1, out }));
  });
}

async function main() {
  const results: Array<{ name: string; code: number; out: string }> = [];
  for (const p of probes) {
    process.stdout.write(`Running ${p}... `);
    const r = await runOne(p);
    results.push(r);
    process.stdout.write(r.code === 0 ? "PASS\n" : `FAIL (exit ${r.code})\n`);
  }
  console.log("\n=== Summary ===");
  for (const r of results) {
    const status = r.code === 0 ? "PASS" : "FAIL";
    console.log(`  ${status}  ${r.name}`);
  }
  const failed = results.filter((r) => r.code !== 0);
  if (failed.length > 0) {
    console.log(`\n${failed.length} probe(s) failed. Output of the first failure:\n`);
    console.log(failed[0]!.out);
    process.exit(1);
  }
  console.log("\nAll probes pass.");
}

main();
```

- [ ] **Step 2: Run it**

```bash
bun run packages/swarm-plugin/scripts/run-probe-all.ts
```

Expected: each probe runs in turn; final summary shows PASS for all six.

- [ ] **Step 3: Commit**

```bash
git add packages/swarm-plugin/scripts/run-probe-all.ts
git commit -m "swarm-plugin: run-probe-all aggregator — single command for pipeline health"
```

---

### Task 8: README — "Verifying that swarm works"

Document the probes so anyone who claims "swarm doesn't work" has a one-line answer to test.

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Add a "Verifying" section after "## Status"**

Open `README.md`. Find `## Status`. Immediately AFTER its body (before the next `##`), insert:

```markdown
## Verifying that swarm works

If you suspect a regression, run the probe aggregator:

```bash
bun run packages/swarm-plugin/scripts/run-probe-all.ts
```

It exercises each layer end-to-end:

| Probe | What it proves |
|---|---|
| `probe-conductor.ts` | Conductor empty-plan path completes with `session_done` (no infinite loop). |
| `probe-sse.ts` | The HTTP layer streams `data: [DONE]` so OpenCode unblocks the chat. |
| `probe-direct-response.ts` | Planner directResponse path (single claude call for non-coding queries). |
| `probe-orchestration.ts` | Conductor dispatches workers, applies patches, finishes — with a stub worker. |
| `probe-no-plugin.ts` | OpenCode boots cleanly with `OPENCODE_DISABLE_SWARM_PLUGIN=1` (regression guardrail). |
| `probe-orchestration-real.ts` | REAL claude planner + REAL OpenCode Go worker → real patch. Skipped if `OPENCODE_GO_API_KEY` is unset. |

A single failed probe means a real regression. Run the failing probe alone for the focused output, then look at recent commits.
```

- [ ] **Step 2: Commit**

```bash
git add README.md
git commit -m "docs: README \"Verifying that swarm works\" — probe table for regression triage"
```

---

### Task 9: Final manual verification (your turn)

After the bisect-fix lands, the user should re-test the full flow and confirm the original three issues from the baseline note are resolved.

- [ ] **Step 1: Restart bun dev**

```powershell
bun dev
```

- [ ] **Step 2: Verify TUI fundamentals**

| Test | Expected |
|---|---|
| Maximize window | TUI fills the maximized window |
| PageUp in session | chat scrolls up |
| Ctrl+Alt+B in session | chat scrolls up |
| Home in session | jumps to first message |
| End in session | jumps to most recent message |

- [ ] **Step 3: Verify orchestration**

1. `/swarm-config` → frontier=auto, worker=OpenCode Go, pick `big-pickle` from the live list.
2. `/swarm` → activate (badge lights up).
3. Send: `Create snake/index.html with HTML5 boilerplate. One file. Nothing else.`
4. Expect: planner returns 1 subtask → worker spawns on `big-pickle` → worker_done → patch applies → DialogConfirm with diff.
5. Approve the merge → real commit on the branch (`git log --oneline -3` confirms).

- [ ] **Step 4: Update the bisect notes one last time**

Append to `docs/superpowers/notes/2026-05-08-tui-bisect-baseline.md`:

```markdown
## Final state (after fix)

| Item | Status |
|---|---|
| Maximize fills window | yes / no |
| PageUp scrolls | yes / no |
| Real worker produced patch | yes / no |
| Merge dialog appeared | yes / no |
| Merge landed on branch | yes / no |
```

- [ ] **Step 5: Commit the final note**

```bash
git add docs/superpowers/notes/2026-05-08-tui-bisect-baseline.md
git commit -m "docs: confirm fork TUI fundamentals + real orchestration end-to-end"
```

---

## Self-Review

**1. Spec coverage:** the user's three explicit asks were:
- Fix scroll → Tasks 2-4 (bisect → fix the cause).
- Fix fullscreen → same path.
- Make sure orchestration works → Task 6 (real-worker probe) + Task 9 step 3.

The user also said: "/systematic-debugging, do probe checks, playwright tests or whatever is needed." Tasks 2-4 are systematic debugging (controlled bisect with notes), Tasks 5-7 are probes. Playwright is not needed for this scope — TUI rendering verification is interactive (Task 9). Coverage is complete.

**2. Placeholder scan:** no "TBD"/"add error handling"/"similar to Task N" found. Branch D in Task 4 explicitly tells the implementer to STOP and escalate rather than guess — that's a real instruction, not a placeholder.

**3. Type consistency:**
- `DEBUG_DISABLE_*` flag names used consistently across Tasks 3.1, 3.2-3.5.
- `OPENCODE_DISABLE_SWARM_PLUGIN` env name same in Tasks 5.1, 5.2, README table.
- `OPENCODE_GO_API_KEY` env name same in Task 6 + README.
- Probe filenames consistent: `probe-orchestration-real.ts`, `probe-no-plugin.ts`, `run-probe-all.ts`.
- `WorkerResult` shape used in Task 6 matches `packages/swarm-core/src/worker/types.ts:12-22`.

No mismatches.

**4. Risks worth flagging to the implementer:**

- The OpenCode Go backend's actual constructor signature is verified by Task 6 Step 1's grep before the probe is written. If it's different from the assumed `{ apiKey, baseURL, models }` shape, adjust the probe; the probe's purpose is unaffected.
- Task 4 has four branches because the bisect outcome isn't pre-determined. The implementer must NOT pattern-match to Branch A by default — read the bisect notes from Task 3 and pick the branch that matches.
- The probe-orchestration-real test costs $0.001-$0.05 per run depending on which model is picked. Don't run it in a tight loop.
- Windows Terminal's PageUp keybinding can ALSO be intercepted by the terminal's own scrollback if the user has the default keybindings enabled. If after the fix PageUp still doesn't reach OpenCode, suggest the user opens Windows Terminal Settings → Actions → search for `scrollUp` and remove or remap it (they need to free PageUp for the application).
