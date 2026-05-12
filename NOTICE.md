# Swarm — Notice of Provenance and Attribution

## Origin

This repository contains **Swarm**, a hybrid coding-agent TUI built as a fork of
**[sst/opencode](https://github.com/sst/opencode)** at release **v1.14.39**
(upstream SHA `773078e81`).

The first commit of this repository (`Initial import: sst/opencode v1.14.39`)
imports the upstream codebase as a single snapshot. The full upstream commit
history is preserved in the original repository linked above. All subsequent
commits in this repository are Swarm-specific work authored by the Swarm
maintainers.

## License

sst/opencode is distributed under the **MIT License** — a copy of the original
license is preserved at [`LICENSE`](LICENSE) in this repository. The MIT license
notice and copyright statements of the upstream authors are retained in full.

Swarm-specific modifications and additions (the `@swarm/core` engine package,
the `@swarm/opencode-plugin` TUI plugin, the rebrand of the binary to `swarm`,
the local-provider OpenAI-compatible orchestration server, and all related
work in commits after the initial import) are also distributed under the **MIT
License**, copyright the Swarm maintainers.

## What Swarm adds on top of sst/opencode

- `packages/swarm-core/` — a separable npm-shaped TypeScript library that owns
  the orchestration engine: Conductor, Router, Worker pool, Frontier adapters
  (Claude CLI, Codex CLI), persistence via Drizzle/SQLite, git worktree
  management, and the local OpenAI-compatible chat-completions server.
- `packages/swarm-plugin/` — the OpenCode TUI plugin that registers the
  `home_logo`, `sidebar_content`, and `session_prompt_right` slots, the
  `/swarm`, `/swarm-exit`, `/swarm-config`, and `/swarm-cleanup` slash
  commands, and the merge-review dialog at session end.
- Three coordinated edits in the fork itself for the **product identity**
  rebrand (separate `swarm` binary, separate `~/.config/swarm/` state
  directory, SWARM wordmark on the home screen).

The code-discipline rule of the project is that all visual integration with
the host TUI is plugin-shaped — slots, slash commands, dialog API — so the
upstream-merge surface stays small. The only fork-level edits are the
identity rebrand (binary name, state path, wordmark) and the internal-plugin
registration that auto-loads `@swarm/opencode-plugin` on TUI boot.

## How to verify the provenance

```bash
# The initial import commit:
git log --format="%h %an %s" 6ab75d51e   # or whatever the SHA is now

# Everything Swarm-specific is in the commits that follow:
git log --oneline 6ab75d51e..HEAD

# The upstream snapshot can be diffed against the live sst/opencode v1.14.39:
git diff 773078e81 6ab75d51e   # if 773078e81 is reachable in your clone
```

## Acknowledgements

Thank you to the sst/opencode authors and the broader opencode community for
the host TUI that makes Swarm's plugin-shaped design possible.
