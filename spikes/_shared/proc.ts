import { clean } from "./ansi.ts";
import { log } from "./log.ts";

export interface ProcRun {
  cmd: string;
  args: string[];
  cwd: string;
  onData: (cleanChunk: string, rawChunk: string) => void;
  timeoutMs: number;
  env?: Record<string, string>;
}

export interface ProcResult {
  exitCode: number | null;
  fullStdout: string;
  rawStdout: string;
  durationMs: number;
  timedOut: boolean;
}

/**
 * Pipe-based subprocess runner (no PTY). claude / codex detect non-TTY
 * stdout and skip their workspace-trust prompt + interactive welcome screen,
 * which is exactly what we want for scripted spike runs.
 *
 * Bun's `Bun.spawn` auto-resolves `.cmd` / `.bat` shims on Windows, so we
 * don't need the cmd.exe wrapper here.
 */
export async function runProc(opts: ProcRun): Promise<ProcResult> {
  const start = Date.now();
  log.info({ cmd: opts.cmd, args: opts.args }, "proc spawn");

  const proc = Bun.spawn({
    cmd: [opts.cmd, ...opts.args],
    cwd: opts.cwd,
    env: { ...(process.env as Record<string, string>), ...(opts.env ?? {}) },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe"
  });

  let fullStdout = "";
  let rawStdout = "";
  let timedOut = false;

  const stdoutReader = (async () => {
    if (!proc.stdout) return;
    const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const raw = decoder.decode(value, { stream: true });
      rawStdout += raw;
      const c = clean(raw);
      fullStdout += c;
      opts.onData(c, raw);
    }
  })();

  const stderrReader = (async () => {
    if (!proc.stderr) return;
    const reader = (proc.stderr as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const raw = decoder.decode(value, { stream: true });
      rawStdout += raw; // merge for fixture capture
    }
  })();

  const timer = setTimeout(() => {
    timedOut = true;
    log.warn({ cmd: opts.cmd }, "proc timeout, killing");
    proc.kill();
  }, opts.timeoutMs);

  const exitCode = await proc.exited;
  clearTimeout(timer);
  await Promise.all([stdoutReader, stderrReader]);

  return {
    exitCode,
    fullStdout,
    rawStdout,
    durationMs: Date.now() - start,
    timedOut
  };
}
