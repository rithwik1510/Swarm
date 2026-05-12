# Spike #3 — claude CLI planner + executor

**Date:** 2026-05-06
**Run:** 2 (final). Run 1 documented intermediate findings; this version supersedes it.
**Mode:** non-interactive, pipe-based subprocess (NOT PTY)
**CLI version:** Claude Code v2.1.128

## Verdict

```
VERDICT: pass — both planner and executor work cleanly under non-TTY pipe mode with --system-prompt + --output-format json + --max-turns + --permission-mode acceptEdits.
```

## Final flag set

### Planner role
```bash
claude \
  --max-turns 1 \
  --output-format json \
  --system-prompt "<planner system prompt>" \
  -p "<user task + repo tree>"
```

### Executor role
```bash
claude \
  --permission-mode acceptEdits \
  --max-turns 8 \
  --output-format json \
  --system-prompt "<executor system prompt>" \
  -p "<plain-English edit instruction>"
```

## Q1: Does the planner emit valid JSON?
Yes. Run 2 returned `fenceCount: 1` and a 4-subtask plan inside the requested `swarm-plan` fence. JSON is well-formed; all required fields (`id`, `desc`, `complexity`, `fileSet`, `dependsOn`) populated.

## Q2: Are the complexity tags sane?
Yes. Sample task ("rename getUserData to fetchUser, add docstrings, write a Jest test, fix README typo") produced:

| Subtask | Tag | Reasonable? |
|---|---|---|
| rename-symbol | easy | ✓ — simple find-replace |
| add-docstrings | easy | ✓ — local edit, no logic change |
| write-jest-test | medium | ✓ — requires reading the function |
| fix-readme-typo | easy | ✓ — trivial |

`dependsOn` correctly chains docstring + test after rename. The planner-as-frontier-model architecture from the design doc is validated.

## Q3: Does the executor complete autonomously and edit the file?
Yes. Run 2: `fileEdited: true`. Final content:
```typescript
/**
 * Fetches a user by id. Returns null if no user with that id exists.
 */
export function fetchUser(id: string) { return null; }
```

Stable JSON envelope returned (`is_error: false`). Exit code 0.

## Q4: Is PTY output parseable?
**Pivot — we do NOT use PTY.** Claude in PTY mode showed the workspace-trust dialog and the interactive welcome banner. Switching to a pipe-based subprocess (`Bun.spawn` with `stdin: "ignore", stdout: "pipe"`) makes Claude detect non-TTY and skip both. The `runProc` helper in `_shared/proc.ts` is the production runner; the original `_shared/pty.ts` is unused for these spikes (kept for reference).

## Q5: Cost-telemetry side-check
The JSON envelope includes `total_cost_usd`, `usage` (input/output tokens, cache, service tier), and `duration_api_ms`. **Cost telemetry IS available from claude-cli output**, fully parseable. Per-turn cost tracking is feasible for the Swarm cost footer without falling back to "see your account dashboard."

## Architecturally important findings

These are decisions / risks that locked or shifted during this spike:

1. **PTY → pipe.** The design's "PTY for stdin injection" assumption was based on the REPL plan. With non-interactive mode, pipes are correct; PTY actively hurts (forces interactive UI). Update D8 in design accordingly.
2. **Project-memory bleed is real.** Run 1 hit it badly (claude pulled NanoClaw context from another directory). Fix: `--system-prompt` (full replace) — NOT `--append-system-prompt` (which appends to the polluted default). The Frontier adapter MUST use `--system-prompt`.
3. **`--bare` strips auth.** It also strips keychain reads, which is where claude's OAuth token lives — a v0 adapter cannot use `--bare` even though it would otherwise be ideal. Use `--system-prompt` to get the same isolation effect without losing auth.
4. **Workspace trust dialog only appears in TTY mode.** Per claude-cli docs: "skipped when stdout is not a TTY." The pipe runner sidesteps it without needing `--dangerously-skip-permissions` (which the Claude Code harness blocks for child Claudes anyway).
5. **`--output-format json` is essential.** Stable envelope with all telemetry. Production must require it.
6. **`--max-turns 1` for planner** is a hard guardrail — claude returns one shot, doesn't loop.
7. **`--permission-mode acceptEdits` for executor** lets it write without prompting, without requiring `--dangerously-skip-permissions`. Matches the design's continuous-fan-out assumption.

## Fixtures captured (for v0 unit tests)

- `spikes/fixtures/claude-planner-stdout.txt` — full envelope JSON
- `spikes/fixtures/claude-executor-stdout.txt` — full envelope JSON
- `spikes/fixtures/claude-summary.json` — parsed result

These become the input fixtures for `frontier/claude.test.ts` per the design's test plan.

## Next: implement `frontier/claude.ts`

The `FrontierCLI` adapter for claude is now unblocked. Implementation outline (Phase 2 task):
- `plan(userTask, repoCtx)`: runProc with `--max-turns 1 --output-format json --system-prompt PLANNER_SYS -p userPrompt`. Parse envelope, extract `swarm-plan` fence, return `Subtask[]`.
- `execute(subtask, worktreePath)`: runProc with `--permission-mode acceptEdits --max-turns 8 --output-format json --system-prompt EXEC_SYS -p plainEnglishInstruction`. Parse envelope. Return Patch (capture `git diff` from worktreePath after run).
- `stream(execId)`: Phase 2.1 — start with synchronous `Promise<Patch>` from execute(); iterate later.
- `close()`: no-op (subprocesses are short-lived per call).
