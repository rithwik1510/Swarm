import { encodeChunk, encodeDoneMarker } from "./openai-compat.ts";

export interface RelayOptions {
  /** chat id passed back in every SSE chunk */
  id: string;
  /** model id echoed back to OpenCode */
  model: string;
  /**
   * Override the claude spawner for tests. Default forks `claude` via Bun.spawn
   * in pipe mode (NOT pty — pty triggers the workspace-trust dialog). The
   * generator MUST yield decoded text fragments (already extracted from
   * stream-json `assistant` events).
   */
  spawn?: (argv: string[]) => AsyncIterable<string>;
}

const DEFAULT_ARGS = [
  "--max-turns", "1",
  "--output-format", "stream-json",
  "--print",
  // claude CLI requires --verbose alongside --output-format stream-json.
  "--verbose"
];

export interface SpawnClaudeTextOptions {
  /** Working directory for the spawned process. Defaults to process.cwd(). */
  cwd?: string;
  /** Aborts the spawned subprocess when this signal fires. Esc-to-interrupt. */
  signal?: AbortSignal;
  /**
   * Hard timeout. Kills the subprocess and ends the iterator if claude does
   * not finish within this many ms. Default 60s — covers slow networks, far
   * exceeds typical claude planner latency.
   */
  timeoutMs?: number;
}

/**
 * Spawn `claude` via Bun.spawn pipe mode and yield decoded text fragments
 * from stream-json `assistant` events. Exported so the Conductor can fall
 * back to a chat-only response when the planner returns an empty plan.
 *
 * Cancellation: if `signal` is provided, an abort kills the subprocess and
 * ends the iterator promptly. `timeoutMs` does the same on a wall-clock
 * deadline. Both are critical so Esc reliably unfreezes the chat.
 */
export async function* spawnClaudeText(
  argv: string[],
  opts: SpawnClaudeTextOptions = {}
): AsyncIterable<string> {
  const timeoutMs = opts.timeoutMs ?? 60_000;
  // Pipe mode: stdin "ignore" + stdout/stderr "pipe" gives us a non-TTY child,
  // which auto-skips both the workspace-trust dialog and the welcome banner.
  const proc = Bun.spawn(["claude", ...argv], {
    cwd: opts.cwd,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe"
  });

  // Wire abort + timeout to subprocess kill so a stuck claude doesn't pin the
  // turn and so Esc reliably unblocks the user's TUI.
  let killed: "abort" | "timeout" | null = null;
  const onAbort = () => {
    killed ??= "abort";
    try { proc.kill(); } catch { /* already dead */ }
  };
  opts.signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => {
    killed ??= "timeout";
    try { proc.kill(); } catch { /* already dead */ }
  }, timeoutMs);

  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      // Process complete lines; keep partial line in buffer.
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        try {
          const obj = JSON.parse(line);
          if (obj.type === "assistant" && obj.message?.content) {
            for (const part of obj.message.content) {
              if (part.type === "text" && typeof part.text === "string") {
                yield part.text;
              }
            }
          }
        } catch {
          // skip malformed json lines
        }
      }
    }
    const code = await proc.exited;
    if (killed === "abort") return;  // user pressed Esc — bail silently
    if (killed === "timeout") {
      throw new Error(`claude exceeded ${timeoutMs}ms timeout. Check that 'claude' is on PATH and authenticated.`);
    }
    if (code !== 0) {
      const err = await new Response(proc.stderr).text();
      throw new Error(`claude exited ${code}: ${err.slice(0, 500) || "(no stderr)"}`);
    }
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onAbort);
    try { reader.releaseLock(); } catch { /* ignore */ }
    // Ensure the subprocess is dead before we resolve — avoids dangling claude
    // processes when the user aborts mid-stream.
    try { proc.kill(); } catch { /* already dead */ }
  }
}

/**
 * Drive `claude -p <userTask>` and translate its stream-json output into
 * OpenAI-compatible SSE chunks. Yields:
 *   1. one chunk with `delta.role = "assistant"` (per OpenAI streaming spec)
 *   2. one chunk per text fragment (`delta.content`)
 *   3. a final chunk with `finish_reason = "stop"`
 *   4. the `data: [DONE]\n\n` marker
 *
 * If the underlying spawn throws (e.g. claude exits nonzero), the error is
 * surfaced as a synthesized content chunk + finish + [DONE] so OpenCode sees
 * a graceful end-of-stream rather than a torn connection.
 */
export async function* relayClaudeToSSE(
  userTask: string,
  opts: RelayOptions
): AsyncIterable<string> {
  const argv = [...DEFAULT_ARGS, "-p", userTask];
  const spawn = opts.spawn ?? spawnClaudeText;

  // Open the assistant role.
  yield encodeChunk({
    id: opts.id,
    model: opts.model,
    choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }]
  });

  try {
    for await (const text of spawn(argv)) {
      yield encodeChunk({
        id: opts.id,
        model: opts.model,
        choices: [{ index: 0, delta: { content: text }, finish_reason: null }]
      });
    }
    yield encodeChunk({
      id: opts.id,
      model: opts.model,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }]
    });
  } catch (err) {
    const msg = (err as Error).message;
    yield encodeChunk({
      id: opts.id,
      model: opts.model,
      choices: [{ index: 0, delta: { content: `\n\n[claude error] ${msg}\n` }, finish_reason: "stop" }]
    });
  }

  yield encodeDoneMarker();
}
