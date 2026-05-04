import { spawn } from "node:child_process";
import { GitApplyMutex } from "./mutex.ts";

export interface GitRunOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  /** Timeout in ms. Default: 60_000. */
  timeoutMs?: number;
}

export interface GitRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

const RETRY_DELAYS_MS = [50, 100, 200, 400, 800]; // D7-5: powers of 2 backoff

/**
 * Spawn `git` with retry-on-index.lock per design directive D7-5.
 * The index.lock collision happens when the Conductor and a Frontier
 * subprocess both touch `.git/worktrees/` concurrently. After 5 failed
 * retries the call surfaces the original error.
 */
export async function gitRun(args: string[], opts: GitRunOptions): Promise<GitRunResult> {
  let lastErr: { stderr: string; code: number } = { stderr: "", code: 0 };

  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    const result = await spawnOnce(args, opts);
    if (result.exitCode === 0) return result;

    const looksLikeLock =
      /index\.lock/i.test(result.stderr) ||
      /Another git process seems to be running/i.test(result.stderr);

    if (!looksLikeLock || attempt === RETRY_DELAYS_MS.length) {
      lastErr = { stderr: result.stderr, code: result.exitCode };
      return result;
    }

    await sleep(RETRY_DELAYS_MS[attempt]);
  }

  return { exitCode: lastErr.code, stdout: "", stderr: lastErr.stderr };
}

function spawnOnce(args: string[], opts: GitRunOptions): Promise<GitRunResult> {
  return new Promise((resolve) => {
    const proc = spawn("git", args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      shell: false,
      windowsHide: true
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => proc.kill(), opts.timeoutMs ?? 60_000);
    proc.stdout?.on("data", (b: Buffer) => (stdout += b.toString("utf8")));
    proc.stderr?.on("data", (b: Buffer) => (stderr += b.toString("utf8")));
    proc.on("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code ?? 1, stdout, stderr });
    });
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Convenience: serialize a sequence of git calls behind the apply-mutex.
 * Use for any multi-step git op (e.g., apply + commit) that must be atomic
 * relative to other Conductor git ops.
 */
export async function gitSerial<T>(mutex: GitApplyMutex, fn: () => Promise<T>): Promise<T> {
  return mutex.run(fn);
}
