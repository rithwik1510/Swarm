import { spawn } from "@lydell/node-pty";
import { clean } from "./ansi.ts";
import { log } from "./log.ts";

export interface PtyRun {
  cmd: string;
  args: string[];
  cwd: string;
  cols?: number;
  rows?: number;
  onData: (cleanChunk: string, rawChunk: string) => void;
  inputs?: Array<{ afterMs: number; text: string }>;
  timeoutMs: number;
  /** Env overrides merged on top of process.env. */
  env?: Record<string, string>;
}

export interface PtyResult {
  exitCode: number | null;
  fullStdout: string;
  rawStdout: string;
  durationMs: number;
  timedOut: boolean;
}

const IS_WINDOWS = process.platform === "win32";

/**
 * Resolve `cmd` + `args` for Windows PTY. On Windows, CLIs like `claude`
 * and `codex` are typically `.cmd` shims; PTY (conpty) can't spawn `.cmd`
 * directly, so we go through `cmd.exe /d /s /c`. On Unix we pass through.
 */
function resolveSpawn(cmd: string, args: string[]): { cmd: string; args: string[] } {
  if (!IS_WINDOWS) return { cmd, args };
  // /d  — disable AutoRun
  // /s  — modify behavior of strings inside quotes
  // /c  — run command then terminate
  return { cmd: "cmd.exe", args: ["/d", "/s", "/c", cmd, ...args] };
}

export async function runPty(opts: PtyRun): Promise<PtyResult> {
  const start = Date.now();
  const { cmd, args } = resolveSpawn(opts.cmd, opts.args);
  log.info({ cmd, args }, "pty spawn");
  const proc = spawn(cmd, args, {
    cwd: opts.cwd,
    cols: opts.cols ?? 120,
    rows: opts.rows ?? 40,
    env: { ...(process.env as Record<string, string>), ...(opts.env ?? {}) }
  });
  let fullStdout = "";
  let rawStdout = "";
  let timedOut = false;
  proc.onData((d) => {
    rawStdout += d;
    const c = clean(d);
    fullStdout += c;
    opts.onData(c, d);
  });
  for (const inp of opts.inputs ?? []) {
    setTimeout(() => proc.write(inp.text), inp.afterMs);
  }
  const timer = setTimeout(() => {
    timedOut = true;
    log.warn({ cmd: opts.cmd }, "pty timeout, killing");
    proc.kill();
  }, opts.timeoutMs);
  return new Promise<PtyResult>((resolve) => {
    proc.onExit(({ exitCode }) => {
      clearTimeout(timer);
      resolve({
        exitCode,
        fullStdout,
        rawStdout,
        durationMs: Date.now() - start,
        timedOut
      });
    });
  });
}
