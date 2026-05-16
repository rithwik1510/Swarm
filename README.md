<p align="center">
  <picture>
    <source srcset="https://img.shields.io/badge/SWARM-visible_hybrid_coding_agent-facc15?style=for-the-badge" media="(prefers-color-scheme: dark)">
    <img src="https://img.shields.io/badge/SWARM-visible_hybrid_coding_agent-1e40af?style=for-the-badge" alt="Swarm">
  </picture>
</p>

<p align="center">
  <b>$20 frontier sub</b> drives the hard work &middot; <b>$10/mo OSS models</b> handle the rest &middot; <b>visible orchestration</b> in your terminal
</p>

<p align="center">
  <a href="#install"><img alt="Bun" src="https://img.shields.io/badge/runtime-bun-f9f1e1?style=flat-square&logo=bun"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-MIT-blue.svg?style=flat-square"></a>
  <a href="#status"><img alt="Status" src="https://img.shields.io/badge/phase-7%20complete-brightgreen?style=flat-square"></a>
</p>

---

## What is Swarm?

Swarm is a **hybrid coding-agent TUI**. It splits your coding tasks across a smart frontier model (the one you already pay $20/mo for) and cheap OSS workers ($10/mo), orchestrating them in a **visible swarm** you watch live in your terminal. Same code quality. A fraction of the cost.

```
Without Swarm:  $20 Claude Pro → rate-limited by hour 2
With Swarm:     $20 frontier sub + $10 OpenCode Go = ~$30/mo total
```

The frontier model plans the work, hands easy/medium subtasks to parallel OSS workers, and handles the hard parts itself. You watch it all happen — planner transcript inline, worker tiles in the sidebar, cost saved ticking up in real time.

## Install

**Prerequisites:** Bun 1.3+, a frontier CLI ([Claude Code](https://claude.ai/code) or [Codex](https://github.com/openai/codex)), and a worker backend (OpenCode Go API key or local [Ollama](https://ollama.com) with `qwen3-coder:7b`).

```bash
git clone https://github.com/rithwik1510/Swarm.git swarm
cd swarm
bun install
bun run packages/swarm-plugin/build
```

## Usage

```bash
bun dev          # boots Swarm in the current directory
```

Inside the TUI:

| Command | What it does |
|---|---|
| `/swarm` | Activate orchestration — frontier plans, workers execute in parallel |
| `/swarm-exit` | Deactivate swarm, back to raw Claude CLI passthrough |
| `/swarm-init` | Generate a starter `AGENTS.md` based on detected project type |
| `/swarm-config` | Pick frontier model, worker backend, and OSS model |
| `/swarm-cleanup` | Remove orphaned worktrees from crashed sessions |
| `Tab` (model picker) | Switch between `Claude CLI` (raw) and `swarm` (orchestrated) |

**Typical flow:** Start in `Claude CLI` mode, chat normally. When you have a real task, type `/swarm` — your next prompt gets planned by the frontier, farmed to workers, and streamed back. The bottom-right badge changes to `swarm`. `/swarm-exit` returns to passthrough when you're done.

### Scrolling

Swarm streams hundreds of lines. OpenCode's built-in keybindings work throughout:

| Key | Action |
|---|---|
| `PageUp` / `Ctrl+Alt+B` | Page up |
| `PageDown` / `Ctrl+Alt+F` | Page down |
| `Ctrl+G` / `Home` | Jump to first message |
| `Ctrl+Alt+G` / `End` | Jump to latest |
| `Ctrl+Alt+Y` / `Ctrl+Alt+E` | Line up / down |

## Configuration

`~/.swarm/config.json` (auto-created on first run):

```json
{
  "frontier": { "cli": "auto", "claudeModel": "sonnet", "codexModel": "" },
  "workers": { "defaultBackend": "auto", "modelPriority": ["minimax-m2.7-free", "kimi-k2.5", "glm-5"], "openCodeGoBaseUrl": "https://opencode.ai/zen/v1" }
}
```

- `frontier.cli` — `"auto"` prefers claude if installed; or `"claude"` / `"codex"`
- `workers.defaultBackend` — `"auto"` uses OpenCode Go if `OPENCODE_GO_API_KEY` is set, else local Ollama

## Architecture

```
[OpenCode TUI]
   ↓ POST /v1/chat/completions
[localhost:7777 — swarm plugin server]
   ↓ runs Conductor
[swarm-core: Conductor → Frontier (claude/codex) + Workers (ollama/opencode-go)]
   ↓ Update events (frontier_msg, worker_*, session_done)
[conductor-stream: translates to OpenAI SSE chunks]
   ↑ streams back to OpenCode
[OpenCode renders as native chat]
```

The plugin registers three TUI slots (`home_logo`, `sidebar_content`, `session_prompt_right`) and four slash commands. The provider config is auto-written to `~/.config/swarm/opencode.json` on boot. The local server uses `idleTimeout: 255s` + 5s SSE keepalive so long planner calls don't time out.

## Verifying it works

```bash
cd packages/swarm-core && bun test    # 90+ tests
cd ../.. && bun run packages/swarm-plugin/scripts/run-probe-all.ts   # end-to-end probes
```

## Project context (AGENTS.md and memory.md)

Swarm reads two files at the start of every session and uses them to give
the planner and workers context about your project:

**`AGENTS.md` (you author this)** — at your repo root. Open standard from
https://agents.md/ (Linux Foundation / AAIF hosted). Describes your project's
layout, test commands, code style, and what's off-limits. Workers read this
before they start coding.

**`.swarm/memory.md` (swarm authors this)** — at `<repo>/.swarm/memory.md`.
Swarm appends a 4-line summary after every session (what got built, what
failed, total cost). The next session's planner sees the rolling summary so
"continue yesterday's project" works without re-explaining.

### Quick start

In the TUI, after `/swarm` activates:

```
/swarm-init    # generates a starter AGENTS.md based on detected project type
```

Then edit `AGENTS.md` to match your project's actual conventions.

### What goes in `.gitignore`?

Up to you. If you want `.swarm/memory.md` to persist across collaborators
and machines, commit it. Otherwise add `.swarm/` to your `.gitignore`.
Swarm uses atomic writes (temp file + rename) so the file is never partially
written.

### Verification gate (optional but recommended)

Set `verifyCommand` in `~/.local/state/swarm/swarm/config.json` (or
`%LOCALAPPDATA%\swarm\swarm\config.json` on Windows). When set, swarm runs
the command in the staging worktree after every worker patch. If the command
exits non-zero, the patch is reverted and the subtask falls back to the
frontier (claude/codex) for a smarter retry.

Example:

```json
{
  "verifyCommand": "bun test",
  "verifyTimeoutMs": 60000
}
```

Workers can't ship code that breaks your tests.

## License

Swarm is built on **[sst/opencode](https://github.com/sst/opencode)** (MIT License) at v1.14.39. All Swarm-specific additions — the `@swarm/core` engine, `@swarm/opencode-plugin` TUI plugin, and product rebrand — are also distributed under the **MIT License**. See [`NOTICE.md`](NOTICE.md) for full provenance and attribution.

---

*Swarm is its own product: separate binary (`swarm`), separate state (`~/.config/swarm/`), separate identity. Vanilla OpenCode installs are unaffected.*
