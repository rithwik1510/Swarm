import stripAnsi from "strip-ansi";

export interface ProcRun {
  cmd: string;
  args: string[];
  cwd: string;
  /** Optional inline stdin payload (sent then closed). */
  stdin?: string;
  /** Env overrides merged on top of process.env. */
  env?: Record<string, string>;
  /** Per-chunk callback for live output (already ANSI-stripped). */
  onData?: (cleanChunk: string, rawChunk: string) => void;
  /** AbortSignal — cancels the spawned process. */
  signal?: AbortSignal;
  timeoutMs: number;
}

export interface ProcResult {
  exitCode: number | null;
  fullStdout: string;
  rawStdout: string;
  durationMs: number;
  timedOut: boolean;
  aborted: boolean;
}

/**
 * Pipe-based subprocess runner. Per CLAUDE.md: claude / codex MUST be
 * driven via pipe (non-TTY), never PTY — non-TTY makes them skip the
 * workspace-trust dialog and welcome banner.
 *
 * Bun.spawn auto-resolves `.cmd` / `.bat` shims on Windows.
 */
export async function runProc(opts: ProcRun): Promise<ProcResult> {
  const start = Date.now();

  const proc = Bun.spawn({
    cmd: [opts.cmd, ...opts.args],
    cwd: opts.cwd,
    env: { ...(process.env as Record<string, string>), ...(opts.env ?? {}) },
    stdin: opts.stdin !== undefined ? "pipe" : "ignore",
    stdout: "pipe",
    stderr: "pipe"
  });

  if (opts.stdin !== undefined && proc.stdin) {
    const writer = proc.stdin as { write: (s: string) => unknown; end: () => unknown };
    writer.write(opts.stdin);
    writer.end();
  }

  let fullStdout = "";
  let rawStdout = "";
  let timedOut = false;
  let aborted = false;

  const stdoutReader = drain(proc.stdout, (raw) => {
    rawStdout += raw;
    const c = stripAnsi(raw);
    fullStdout += c;
    opts.onData?.(c, raw);
  });

  const stderrReader = drain(proc.stderr, (raw) => {
    rawStdout += raw;
  });

  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill();
  }, opts.timeoutMs);

  const onAbort = () => {
    aborted = true;
    proc.kill();
  };
  opts.signal?.addEventListener("abort", onAbort);

  const exitCode = await proc.exited;
  clearTimeout(timer);
  opts.signal?.removeEventListener("abort", onAbort);
  await Promise.all([stdoutReader, stderrReader]);

  return {
    exitCode,
    fullStdout,
    rawStdout,
    durationMs: Date.now() - start,
    timedOut,
    aborted
  };
}

async function drain(
  stream: ReadableStream<Uint8Array> | undefined | null,
  onChunk: (s: string) => void
): Promise<void> {
  if (!stream) return;
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    onChunk(decoder.decode(value, { stream: true }));
  }
}

/** Extract the LAST JSON object on stdout. claude --output-format json prints
 * a single envelope as the last meaningful line. */
export function extractLastJsonObject(stdout: string): unknown | null {
  const lines = stdout.trim().split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (line.startsWith("{") && line.endsWith("}")) {
      try {
        return JSON.parse(line);
      } catch {
        // keep scanning
      }
    }
  }
  return null;
}

/** Extract a fenced JSON block by fence label, e.g. ```swarm-plan ... ``` */
export function extractFencedJson(buf: string, fence: string): unknown[] {
  const re = new RegExp("```" + fence + "\\s*([\\s\\S]*?)```", "g");
  const out: unknown[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(buf)) !== null) {
    try {
      out.push(JSON.parse(m[1].trim()));
    } catch {
      // ignore malformed
    }
  }
  return out;
}
