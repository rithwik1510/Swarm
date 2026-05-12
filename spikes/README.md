# Swarm v0 day-0 spikes

Each spike is a one-shot experiment that locks (or revises) a v0 design decision.

| Spike | File | Budget | Verdict written to | Status |
|-------|------|--------|--------------------|--------|
| #1 OpenCode eval | `findings/01-opencode-eval.md` (compressed; doc-only) | 1h | `findings/01-opencode-eval.md` | done — VERDICT: pass (plugin API path) |
| #2 Codex CLI | `codex.ts` | 3h | `findings/02-codex.md` | pending — needs run |
| #3 claude CLI | `claude.ts` | 3h | `findings/03-claude.md` | pending — needs run |
| #4 OpenCode Go API | `opencode-go.ts` | 2h | `findings/04-opencode-go.md` | pending — needs run |

## Run a spike

From the fork root (this directory's parent):

```bash
bun install                           # once, picks up the spikes workspace
bun run --cwd spikes spike:codex
bun run --cwd spikes spike:claude
OPENCODE_GO_API_KEY=xxx bun run --cwd spikes spike:opencode-go
```

Each spike writes raw stdout/HTTP responses into `fixtures/` (gitignored) and a finding doc into `findings/`. Each finding doc ends with a single line:

```
VERDICT: <pass | fallback | pivot> — <one-line reason>
```

## Why this exists

The design doc (`../../../posan-unknown-design-20260505-143419.md`) mandates four spikes before any production v0 code. Spike #1 was compressed because the user had already smoke-tested OpenCode locally and the only remaining question — TUI integration friction — collapsed once we found the plugin API.

Spikes #2 and #3 verify whether each Frontier CLI emits parseable JSON under PTY conditions for both planner and executor roles. The verdict determines per-CLI delegation mode (marker vs plan-only).

Spike #4 verifies the OpenCode Go raw HTTP schema and pins the real model identifier list.
