# Phase 4 — Critical Path #1 (claude TUI end-to-end)

**Date:** [fill in when verified]
**Run:** 1
**CLI:** Claude Code v2.1.128, model = sonnet
**Worker backend resolved:** [fill in: ollama / opencode_go — whichever auto-resolved on the test machine]
**OpenCode dev:** `bun dev` from fork root with `opencode.jsonc` plugin spec

## Verdict

```
[fill in after manual verification — Task 5 / Task 6 of phase 4 plan]

VERDICT: [pass | fail | partial] — /swarm picker → DialogPrompt task entry →
swarm-session route streams frontier transcript → session_done → merge-review
→ approve → diff lands on main.
```

## Cost line captured

| Item | Amount |
|---|---|
| Frontier (claude sonnet) | $[fill in] |
| Workers (ollama / opencode_go) | $[fill in] |
| Saved vs all-frontier (4× worker estimate) | $[fill in] |

## Screenshots

- `screenshots/05-phase4/01-picker-with-banner.png`
- `screenshots/05-phase4/02-session-mid-run.png`
- `screenshots/05-phase4/03-merge-review.png`
- `screenshots/05-phase4/04-picker-after-approval.png`

## What surfaced during the run

[Empty if everything worked. Otherwise list each issue and the fix that landed in Task 5 Step 4.]

## Open issues / followups

[Anything that worked but felt rough — e.g. "transcript scroll didn't auto-bottom", "worker tile font color was hard to read on the dark theme" — gets logged here for v0.1 polish, NOT fixed in Phase 4.]

## Critical Path #2 (codex frontier) — deferred

Per CLAUDE.md "What's locked, what's open" table: codex adapter flag set is OPEN
pending CLI upgrade. Phase 4 cannot honestly verify the codex path because the
adapter has never been re-validated against the post-upgrade codex CLI.

**Phase 5 gate:** before checking off CP #2, run `spikes/codex.ts` against the
upgraded codex CLI (planner + executor roles, same shape as `spikes/findings/
03-claude.md`). If both pass, run the full Phase 4 Task 5 flow with `frontier.cli
= "codex"` in `~/.swarm/config.json`. Capture cost line, write a
`06-phase5-tui-codex.md` finding parallel to this one.

## Critical Path #3 (OPENCODE_GO_API_KEY worker swap)

[Fill in after Task 8 verification: A) endpoint+auth+model worked, OR B) live API
failed and failover to claude succeeded.]

## Critical Path #4 (crash recovery + cleanup)

[Fill in after Task 9 verification.]

## Critical Path #5 (replay)

[Fill in after Task 9 verification.]
