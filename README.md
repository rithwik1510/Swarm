# Swarm — visible hybrid coding-agent TUI

> Your $20 frontier subscription drives the hard work, $10/mo of OpenCode Go OSS models handle the rest, all in a visible swarm. Same code quality. A fraction of the cost.

Swarm is a forked, rebranded TUI (built on `sst/opencode`, MIT) that lets a frontier coding CLI (Claude Code or Codex) plan a task, hand the easy parts to cheap OSS models, and stitch the result together — all in front of you. It is its own product, with its own binary (`swarm`), its own state directories (`~/.config/swarm/`), and its own brand. Vanilla `opencode` installs are unaffected.

## Install

Prereqs:
- Bun 1.3+
- A frontier CLI on your PATH: [Claude Code](https://claude.ai/code) or [Codex](https://github.com/openai/codex)
- A worker backend: either an OpenCode Go API key (`OPENCODE_GO_API_KEY` env var) OR a local Ollama with `qwen3-coder:7b` pulled

```bash
git clone <repo>
cd opencode-Mutli-Model
bun install
bun run packages/swarm-plugin/build
```

## Use

In OpenCode (the swarm TUI):

| Command | Effect |
|---|---|
| `/swarm` | Activate swarm orchestration: frontier + workers. Preflights worker backend first. |
| `/swarm-exit` | Deactivate swarm; revert active model to Claude CLI. |
| `/swarm-config` | Pick frontier (claude/codex) and worker backend (OpenCode Go / Ollama). For OpenCode Go, fetches the live model list and lets you pick the worker model. |
| `/swarm-cleanup` | Remove orphaned worktrees from crashed sessions. |
| `/models` (Tab) | Pick `Claude CLI` for raw passthrough chat, or `swarm` for orchestration (or use `/swarm` to switch). |

Typical flow: pick `Claude CLI` from `/models`, chat normally. Mid-conversation, type `/swarm` to upgrade to orchestrated mode — your next prompt runs frontier + workers, and the bottom-right model badge changes to read `swarm`. `/swarm-exit` returns to claude-cli passthrough.

### Scrolling chat history

A swarm run streams hundreds of lines (planner output + executor progress + worker output) that often overflow the visible chat. OpenCode has built-in keybindings:

| Action | Key |
|---|---|
| Page up | **PageUp** (also `Ctrl+Alt+B`) |
| Page down | **PageDown** (also `Ctrl+Alt+F`) |
| Half page up / down | `Ctrl+Alt+U` / `Ctrl+Alt+D` |
| Line up / down | `Ctrl+Alt+Y` / `Ctrl+Alt+E` |
| Jump to first message | **Ctrl+G** or **Home** |
| Jump to last message (newest) | **Ctrl+Alt+G** or **End** |

These work whether a turn is streaming or idle.

## Config

`~/.swarm/config.json` (auto-created with defaults on first run):

```json
{
  "frontier": { "cli": "auto", "claudeModel": "sonnet", "codexModel": "" },
  "workers": { "defaultBackend": "auto", "modelPriority": ["minimax-m2.7-free", "kimi-k2.5", "glm-5"], "openCodeGoBaseUrl": "https://opencode.ai/zen/v1" }
}
```

- `frontier.cli`: `"auto"` prefers claude if installed; or `"claude"` / `"codex"`
- `workers.defaultBackend`: `"auto"` uses opencode_go if `OPENCODE_GO_API_KEY` is set, else ollama

## Cost

```
without swarm:  $20 Claude Pro hits rate limit → upgrade to $200+/mo
with swarm:     $20 frontier sub + $10 OpenCode Go = ~$30/mo total
```

## Status

v0 phase 7 complete. Swarm runs as a normal OpenCode session. Two models live in the swarm provider: `claude-cli` (raw claude subprocess passthrough — visible as "Claude CLI" in the picker) and `conductor` (full orchestration — visible as "swarm"). Users start in claude-cli, type `/swarm` mid-conversation to switch into orchestration. Frontier transcript streams inline, worker tiles render in the sidebar. `/swarm-exit` reverts. Local server uses `idleTimeout: 255s` + 5s SSE keepalive so long planner calls don't trip Bun's default 10s timeout.

Run `cd packages/swarm-core && bun test` (90 tests). Live smoke: `bun run examples/live-smoke/main.ts`.

### Architecture

```
[OpenCode TUI]
   ↓ POST /v1/chat/completions
[localhost:7777 (our server in @swarm/opencode-plugin)]
   ↓ runs Conductor
[swarm-core: Conductor → Frontier (claude/codex) + Workers (ollama/opencode_go)]
   ↓ Update events (frontier_msg, worker_*, session_done)
[conductor-stream: translates to OpenAI SSE chunks]
   ↑ streams back to OpenCode
[OpenCode renders as native chat]
```

The provider config is auto-written to `~/.config/swarm/opencode.json` on first boot. The user picks `swarm/conductor` from OpenCode's model picker (Tab key) and starts using swarm.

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

## Dev loop

To run Swarm in development:

```powershell
# 1. Clone + install (once per machine)
git clone <repo-url> opencode-Mutli-Model
cd opencode-Mutli-Model
bun install

# 2. Verify the engine is healthy
cd packages/swarm-core
bun test                                    # expect 70+ pass
bun run examples/live-smoke/main.ts         # expect "live smoke OK."

# 3. Run Swarm
cd ../..
bun dev                                     # boots Swarm in current dir
                                            # splash reads SWARM (not opencode)
                                            # state lives in ~/.config/swarm/

# 4. In the TUI, type /swarm and walk the flow:
#    - picker shows preflight banner
#    - "+ New session" opens the task-entry dialog
#    - typing a task starts a real claude session, frontier transcript streams
#    - on session_done, merge-review opens
#    - approve to land the diff on main
```

The plugin is loaded via `INTERNAL_TUI_PLUGINS` in `packages/opencode/src/cli/cmd/tui/plugin/internal.ts`. Edits to plugin source are picked up on the next `bun dev` restart.

Note: Swarm has its own auth state separate from any vanilla `opencode` install you may already have. On first boot, you'll re-authenticate inside swarm (which is correct — separate product, separate auth). Your existing `~/.config/opencode/` is untouched.

## Provenance

Swarm is a fork of [`sst/opencode`](https://github.com/sst/opencode) (MIT) at SHA `773078e81` (v1.14.39). It inherits the OpenCode plumbing (TUI scaffolding, OpenCode Go HTTP client, Effect/Drizzle/opentui/SolidJS infrastructure) and adds the swarm orchestration layer (Conductor, Router, Worker pool, Frontier subprocess wrappers, swarm pane, 3-worktree management) per `swarm-vision.md` and `posan-unknown-design-20260505-143419.md` in this repo. The fork is rebranded as a separate product per the design vision: different binary (`swarm`), different state directories (`~/.config/swarm/`), different identity. Vanilla OpenCode installs are unaffected.

---

*Below: upstream opencode fork README*

<p align="center">
  <a href="https://opencode.ai">
    <picture>
      <source srcset="packages/console/app/src/asset/logo-ornate-dark.svg" media="(prefers-color-scheme: dark)">
      <source srcset="packages/console/app/src/asset/logo-ornate-light.svg" media="(prefers-color-scheme: light)">
      <img src="packages/console/app/src/asset/logo-ornate-light.svg" alt="OpenCode logo">
    </picture>
  </a>
</p>
<p align="center">The open source AI coding agent.</p>
<p align="center">
  <a href="https://opencode.ai/discord"><img alt="Discord" src="https://img.shields.io/discord/1391832426048651334?style=flat-square&label=discord" /></a>
  <a href="https://www.npmjs.com/package/opencode-ai"><img alt="npm" src="https://img.shields.io/npm/v/opencode-ai?style=flat-square" /></a>
  <a href="https://github.com/anomalyco/opencode/actions/workflows/publish.yml"><img alt="Build status" src="https://img.shields.io/github/actions/workflow/status/anomalyco/opencode/publish.yml?style=flat-square&branch=dev" /></a>
</p>

<p align="center">
  <a href="README.md">English</a> |
  <a href="README.zh.md">简体中文</a> |
  <a href="README.zht.md">繁體中文</a> |
  <a href="README.ko.md">한국어</a> |
  <a href="README.de.md">Deutsch</a> |
  <a href="README.es.md">Español</a> |
  <a href="README.fr.md">Français</a> |
  <a href="README.it.md">Italiano</a> |
  <a href="README.da.md">Dansk</a> |
  <a href="README.ja.md">日本語</a> |
  <a href="README.pl.md">Polski</a> |
  <a href="README.ru.md">Русский</a> |
  <a href="README.bs.md">Bosanski</a> |
  <a href="README.ar.md">العربية</a> |
  <a href="README.no.md">Norsk</a> |
  <a href="README.br.md">Português (Brasil)</a> |
  <a href="README.th.md">ไทย</a> |
  <a href="README.tr.md">Türkçe</a> |
  <a href="README.uk.md">Українська</a> |
  <a href="README.bn.md">বাংলা</a> |
  <a href="README.gr.md">Ελληνικά</a> |
  <a href="README.vi.md">Tiếng Việt</a>
</p>

[![OpenCode Terminal UI](packages/web/src/assets/lander/screenshot.png)](https://opencode.ai)

---

### Installation

```bash
# YOLO
curl -fsSL https://opencode.ai/install | bash

# Package managers
npm i -g opencode-ai@latest        # or bun/pnpm/yarn
scoop install opencode             # Windows
choco install opencode             # Windows
brew install anomalyco/tap/opencode # macOS and Linux (recommended, always up to date)
brew install opencode              # macOS and Linux (official brew formula, updated less)
sudo pacman -S opencode            # Arch Linux (Stable)
paru -S opencode-bin               # Arch Linux (Latest from AUR)
mise use -g opencode               # Any OS
nix run nixpkgs#opencode           # or github:anomalyco/opencode for latest dev branch
```

> [!TIP]
> Remove versions older than 0.1.x before installing.

### Desktop App (BETA)

OpenCode is also available as a desktop application. Download directly from the [releases page](https://github.com/anomalyco/opencode/releases) or [opencode.ai/download](https://opencode.ai/download).

| Platform              | Download                              |
| --------------------- | ------------------------------------- |
| macOS (Apple Silicon) | `opencode-desktop-darwin-aarch64.dmg` |
| macOS (Intel)         | `opencode-desktop-darwin-x64.dmg`     |
| Windows               | `opencode-desktop-windows-x64.exe`    |
| Linux                 | `.deb`, `.rpm`, or AppImage           |

```bash
# macOS (Homebrew)
brew install --cask opencode-desktop
# Windows (Scoop)
scoop bucket add extras; scoop install extras/opencode-desktop
```

#### Installation Directory

The install script respects the following priority order for the installation path:

1. `$OPENCODE_INSTALL_DIR` - Custom installation directory
2. `$XDG_BIN_DIR` - XDG Base Directory Specification compliant path
3. `$HOME/bin` - Standard user binary directory (if it exists or can be created)
4. `$HOME/.opencode/bin` - Default fallback

```bash
# Examples
OPENCODE_INSTALL_DIR=/usr/local/bin curl -fsSL https://opencode.ai/install | bash
XDG_BIN_DIR=$HOME/.local/bin curl -fsSL https://opencode.ai/install | bash
```

### Agents

OpenCode includes two built-in agents you can switch between with the `Tab` key.

- **build** - Default, full-access agent for development work
- **plan** - Read-only agent for analysis and code exploration
  - Denies file edits by default
  - Asks permission before running bash commands
  - Ideal for exploring unfamiliar codebases or planning changes

Also included is a **general** subagent for complex searches and multistep tasks.
This is used internally and can be invoked using `@general` in messages.

Learn more about [agents](https://opencode.ai/docs/agents).

### Documentation

For more info on how to configure OpenCode, [**head over to our docs**](https://opencode.ai/docs).

### Contributing

If you're interested in contributing to OpenCode, please read our [contributing docs](./CONTRIBUTING.md) before submitting a pull request.

### Building on OpenCode

If you are working on a project that's related to OpenCode and is using "opencode" as part of its name, for example "opencode-dashboard" or "opencode-mobile", please add a note to your README to clarify that it is not built by the OpenCode team and is not affiliated with us in any way.

### FAQ

#### How is this different from Claude Code?

It's very similar to Claude Code in terms of capability. Here are the key differences:

- 100% open source
- Not coupled to any provider. Although we recommend the models we provide through [OpenCode Zen](https://opencode.ai/zen), OpenCode can be used with Claude, OpenAI, Google, or even local models. As models evolve, the gaps between them will close and pricing will drop, so being provider-agnostic is important.
- Built-in opt-in LSP support
- A focus on TUI. OpenCode is built by neovim users and the creators of [terminal.shop](https://terminal.shop); we are going to push the limits of what's possible in the terminal.
- A client/server architecture. This, for example, can allow OpenCode to run on your computer while you drive it remotely from a mobile app, meaning that the TUI frontend is just one of the possible clients.

---

**Join our community** [Discord](https://discord.gg/opencode) | [X.com](https://x.com/opencode)
