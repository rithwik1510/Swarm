import { gitRun } from "../git/wrapper.ts";
import { GitApplyMutex } from "../git/mutex.ts";
import { statSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";

export interface ApplyOpts {
  stagingPath: string;
  patchPath: string;
  mutex: GitApplyMutex;
  /** Shell command run after `git apply --3way` and before commit.
   *  Exit 0 = accept; non-zero = revert + return applied:false. */
  verifyCommand?: string;
  /** Hard timeout for verifyCommand in ms. Default: 60_000. */
  verifyTimeoutMs?: number;
}

export interface ApplyResult {
  applied: boolean;
  reason: string;
}

export async function applyWorkerPatch(opts: ApplyOpts): Promise<ApplyResult> {
  return opts.mutex.run(async () => {
    let patchSize = 0;
    try { patchSize = statSync(opts.patchPath).size; } catch { return { applied: false, reason: "patch file not found" }; }
    if (patchSize === 0 || readFileSync(opts.patchPath, "utf8").trim().length === 0) {
      return { applied: false, reason: "worker produced no changes" };
    }

    const apply = await gitRun(["apply", "--3way", "--whitespace=nowarn", opts.patchPath], { cwd: opts.stagingPath });
    if (apply.exitCode !== 0) {
      await gitRun(["reset", "--hard"], { cwd: opts.stagingPath });
      return { applied: false, reason: apply.stderr.trim() || "git apply failed" };
    }
    await gitRun(["add", "-A"], { cwd: opts.stagingPath });
    const status = await gitRun(["status", "--porcelain"], { cwd: opts.stagingPath });
    if (status.stdout.trim().length === 0) {
      return { applied: false, reason: "worker produced no changes (patch was a no-op)" };
    }
    if (opts.verifyCommand) {
      const vr = await runVerifyCommand(opts.verifyCommand, opts.stagingPath, opts.verifyTimeoutMs ?? 60_000);
      if (!vr.ok) {
        const reset = await gitRun(["reset", "--hard"], { cwd: opts.stagingPath });
        const resetNote = reset.exitCode !== 0
          ? ` (additionally: git reset failed — ${reset.stderr.trim() || "exit " + reset.exitCode})`
          : "";
        return { applied: false, reason: vr.reason + resetNote };
      }
    }

    const commit = await gitRun(["commit", "-m", "swarm: worker patch"], { cwd: opts.stagingPath });
    if (commit.exitCode !== 0) {
      return { applied: false, reason: commit.stderr.trim() };
    }
    return { applied: true, reason: "" };
  });
}

interface VerifyResult { ok: boolean; reason: string; }

function runVerifyCommand(cmd: string, cwd: string, timeoutMs: number): Promise<VerifyResult> {
  return new Promise((resolve) => {
    let timedOut = false;
    let output = "";

    const child = spawn(cmd, { cwd, shell: true });

    child.stdout?.on("data", (d: Buffer) => { output += d.toString(); });
    child.stderr?.on("data", (d: Buffer) => { output += d.toString(); });

    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === "win32" && child.pid) {
        // On Windows, child.kill() only kills the cmd.exe shell, not its
        // children. Use taskkill /F /T to kill the whole process tree.
        const killer = spawn("taskkill", ["/F", "/T", "/PID", String(child.pid)], { shell: false });
        killer.on("error", () => {
          // taskkill missing or failed; fall back to in-process kill so we still
          // exit the timeout path without leaking the timer.
          try { child.kill("SIGKILL"); } catch { /* ignore */ }
        });
      } else {
        child.kill("SIGKILL");
      }
    }, timeoutMs);

    child.on("error", (err: Error) => {
      clearTimeout(timer);
      resolve({ ok: false, reason: `verify failed: ${err.message}` });
    });

    child.on("close", (code: number | null) => {
      clearTimeout(timer);
      if (timedOut) {
        resolve({ ok: false, reason: `verify command timed out after ${timeoutMs}ms` });
        return;
      }
      if (code === 0) {
        resolve({ ok: true, reason: "" });
      } else {
        const tail = output.slice(-500);
        resolve({ ok: false, reason: `verify failed (exit ${code}): ${tail}` });
      }
    });
  });
}

export interface RebaseOpts {
  stagingPath: string;
  frontierBranch: string;
  mutex: GitApplyMutex;
}

export async function rebaseStagingOnFrontier(opts: RebaseOpts): Promise<{ ok: boolean; reason: string }> {
  return opts.mutex.run(async () => {
    const r = await gitRun(["rebase", opts.frontierBranch], { cwd: opts.stagingPath });
    if (r.exitCode !== 0) {
      await gitRun(["rebase", "--abort"], { cwd: opts.stagingPath });
      return { ok: false, reason: r.stderr.trim() };
    }
    return { ok: true, reason: "" };
  });
}
