# Spike #1 — OpenCode TUI evaluation

**Mode:** Compressed (user already smoke-tested opencode locally with multiple models / API keys; only the integration-friction questions remained).

## Q1: Pane layout — `app.tsx`

**Location:** [packages/opencode/src/cli/cmd/tui/app.tsx](../../packages/opencode/src/cli/cmd/tui/app.tsx)

The TUI is a SolidJS provider tree wrapping a `<Switch><Match>` route renderer. Routes seen so far: `home`, `session`, `plugin/<id>`. The session route is a single chat transcript today. Adding a 2-pane layout means **adding a new route** (e.g. `plugin/swarm`) rather than rewriting the existing session route.

## Q2: Event/message bus

`useEvent()` from [packages/opencode/src/cli/cmd/tui/context/event.ts](../../packages/opencode/src/cli/cmd/tui/context/event.ts) carries an `EventSource`-shaped stream from the SDK layer. UI state flows through SolidJS signals. The `state` portion of the plugin API exposes `sync.data.message`, `sync.data.todo`, `sync.data.session_status` and friends as reactive accessors (see `stateApi` at `app.tsx` plugin api). Worker progress events plug in cleanly as their own signals owned by Swarm — no need to graft into OpenCode's event bus.

## Q3: Provider adapters / OpenCode Go

`provider/provider.ts` references opencode-zen branding for the Go subscription. The provider system itself is generic (any OpenAI-compatible URL works, as evidenced by user's prior testing). For Workers, we have two clean paths:
- **Reuse opencode's existing Go HTTP client** if visible from the plugin scope, OR
- **Roll a thin client** ourselves (≤30 LOC of `fetch`).

Spike #4 will pick.

## Q4: Slash command framework

[packages/opencode/src/cli/cmd/tui/component/dialog-command.tsx](../../packages/opencode/src/cli/cmd/tui/component/dialog-command.tsx) exposes `useCommandDialog()` with a `register(cb)` API that returns an unregister function. Plugins call the same API through `api.command.register()` — see [packages/opencode/src/cli/cmd/tui/plugin/api.tsx:208](../../packages/opencode/src/cli/cmd/tui/plugin/api.tsx#L208). Adding `/swarm` is a single `command.register(() => [{ title: "Swarm", value: "swarm", slash: { name: "swarm" }, onSelect: ... }])` call.

## Q5: Friction list (places OpenCode fights us)

Compressed expectation was 3-item friction list. **Actual: zero items.** OpenCode ships a full plugin API surface (`@opencode-ai/plugin/tui`) including:
- `command.register()` — slash commands
- `route.register(list: TuiRouteDefinition[])` — *register entire new routes including their render function*
- `route.navigate(name, params)` — programmatic nav
- `ui.Slot<Name>` — slot-based composition into existing layout
- `ui.Prompt` — reuse the input prompt component
- `state` reactive API — read sessions, messages, diff, todos, todos, lsp, mcp
- `lifecycle.signal` + `onDispose` — proper teardown

This is exactly the surface a swarm-pane needs. **Major architectural insight: Swarm should ship as a TUI plugin (`@swarm/opencode-plugin`), not as a hard fork modification.**

## Implications for v0 architecture

This finding revises the design's "Fork target" decision (D5):

- **Old plan:** Fork `sst/opencode` → vendor at SHA → modify `app.tsx` to host SwarmPane → carry upstream-divergence pain forever (or PR upstream as feature).
- **New plan:** **Plug in via TUI plugin API.** Build `@swarm/opencode-plugin` as a separate package. The fork at `opencode-Mutli-Model/` becomes a *development reference checkout* (so we can read source, run `bun dev`, and test against a known-good build) rather than the codebase we ship from.

What this saves:
- No `app.tsx` edits → no upstream rebase pain
- Plugin can be installed by any opencode user via opencode's plugin loader → distribution is `bun add @swarm/opencode-plugin` not "use our fork"
- `swarm-core` (Conductor / Router / Worker pool / Frontier adapters) stays a pure TS library; the plugin is a thin SolidJS shell on top

What this costs:
- We're bound to the plugin API surface. If we need something not exposed (e.g., custom keybinds at root level, transcript pane modifications), we'd hit a wall. **Mitigation:** spikes #2/#3/#4 don't depend on plugin-API completeness, so we can revisit if we hit a wall in Phase 2 implementation.
- We can't (cleanly) replace the agent loop with our Conductor — but we don't need to. The Conductor runs in `swarm-core` as its own process/orchestrator; the plugin provides the visible swarm pane and `/swarm <task>` entry point.

## Verdict

```
VERDICT: pass — plugin API is full-surface; Swarm ships as @swarm/opencode-plugin, not as a fork. Major de-risking event.
```
