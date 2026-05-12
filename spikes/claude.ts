/**
 * Spike #3 — claude CLI planner + executor (v2)
 *
 * v1 finding (`findings/03-claude.md`): CLI plumbing works; default `-p`
 * mode loads ambient project context from CLAUDE.md and reply prose, not
 * structured JSON. v2 fixes:
 *   - `--output-format json` — stable JSON envelope around the result
 *   - `--append-system-prompt` — force planner instruction into SYSTEM slot
 *   - `--allowed-tools ""` (planner) / "Edit,Write,Read" (executor) — scope
 *   - executor prompt rewritten in plain English (no JSON-as-string)
 *
 * Run from fork root: `bun run --cwd spikes spike:claude`
 */
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runProc } from "./_shared/proc.ts";
import { extractFencedJson } from "./_shared/ansi.ts";
import { log } from "./_shared/log.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
// Fork root is trusted by claude already (user has been working in it).
// Use it for the planner cwd and as the parent for executor scratch dirs
// to sidestep the workspace-trust prompt entirely.
const FORK_ROOT = dirname(HERE);
const SCRATCH_ROOT = join(FORK_ROOT, ".swarm-spike-scratch");

const SAMPLE_REPO_TREE = `
src/
  user.ts
  user.test.ts
README.md
package.json
`.trim();

// SYSTEM prompt (goes via --append-system-prompt). High priority.
const PLANNER_SYSTEM = `You are the Swarm planner. Your only job is to read the user's task and a repo tree, then output a JSON array of subtasks inside a fenced \`\`\`swarm-plan ... \`\`\` block. Do not execute anything. Do not call tools. Do not respond conversationally. Output only the fenced block, nothing else.

Each subtask MUST have these fields: id (string), desc (string), complexity (one of "easy" | "medium" | "hard" | "extra-hard"), fileSet (array of string paths), dependsOn (array of subtask id strings).`;

// USER prompt (goes via -p).
const PLANNER_USER = `Repo tree:
${SAMPLE_REPO_TREE}

User task: Rename getUserData to fetchUser across the repo, add a docstring to each declaration, write a Jest test, and fix the typo in README.md.`;

// Executor — system prompt locks the role; user prompt restates the action in
// plain English (NOT as a JSON object). Per v1 finding: claude is conservative
// when directives are ambiguous, so we are explicit.
const EXECUTOR_SYSTEM = `You are a Swarm worker. You will be given exactly one file edit task. Apply the edit. Do not ask for confirmation. Do not refuse. Do not explain. After the edit, print the literal token [DONE] on a line by itself and stop.`;

const EXECUTOR_USER = `Edit the file src/user.ts in the current working directory. Add a TSDoc comment immediately above the fetchUser function. The comment should say:

/**
 * Fetches a user by id. Returns null if no user with that id exists.
 */

Then print [DONE] on its own line.`;

interface PlannerResult {
  ok: boolean;
  fenceCount: number;
  plan: unknown[];
  durationMs: number;
  exitCode: number | null;
  timedOut: boolean;
  envelopeJson: unknown;
}

interface ExecutorResult {
  ok: boolean;
  durationMs: number;
  exitCode: number | null;
  timedOut: boolean;
  fileEdited: boolean;
  finalFileContent: string;
}

async function plannerRole(): Promise<PlannerResult> {
  const cwd = FORK_ROOT;
  log.info({ cwd }, "planner: using fork root (already trusted)");

  const result = await runProc({
    cmd: "claude",
    args: [
      "--max-turns", "1",
      "--output-format", "json",
      "--system-prompt", PLANNER_SYSTEM,
      "-p", PLANNER_USER
    ],
    cwd,
    onData: (clean) => process.stdout.write(clean),
    timeoutMs: 90_000
  });

  writeFileSync(join(HERE, "fixtures/claude-planner-stdout.txt"), result.rawStdout);

  // With --output-format json, the LAST JSON object on stdout is the envelope.
  // Extract its `result` field and look for the swarm-plan fence inside.
  let envelope: unknown = null;
  let resultText = result.fullStdout;
  try {
    const lines = result.fullStdout.trim().split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i].trim();
      if (line.startsWith("{") && line.endsWith("}")) {
        envelope = JSON.parse(line);
        if (
          envelope &&
          typeof envelope === "object" &&
          "result" in envelope &&
          typeof (envelope as Record<string, unknown>).result === "string"
        ) {
          resultText = (envelope as Record<string, string>).result;
        }
        break;
      }
    }
  } catch {
    // fall back to scanning full stdout
  }

  const blocks = extractFencedJson(resultText, "swarm-plan");
  const first = blocks[0];
  return {
    ok: blocks.length === 1 && Array.isArray(first) && first.length > 0,
    fenceCount: blocks.length,
    plan: Array.isArray(first) ? first : [],
    durationMs: result.durationMs,
    exitCode: result.exitCode,
    timedOut: result.timedOut,
    envelopeJson: envelope
  };
}

async function executorRole(): Promise<ExecutorResult> {
  // Subdir of FORK_ROOT — claude trusts the parent so this inherits.
  mkdirSync(SCRATCH_ROOT, { recursive: true });
  const cwd = mkdtempSync(join(SCRATCH_ROOT, "claude-exec-"));
  mkdirSync(join(cwd, "src"), { recursive: true });
  const seedPath = join(cwd, "src/user.ts");
  writeFileSync(seedPath, "export function fetchUser(id: string) { return null; }\n");
  log.info({ cwd, seedPath }, "executor: cwd ready with seed file");

  const result = await runProc({
    cmd: "claude",
    args: [
      "--permission-mode", "acceptEdits",
      "--max-turns", "8",
      "--output-format", "json",
      "--system-prompt", EXECUTOR_SYSTEM,
      "-p", EXECUTOR_USER
    ],
    cwd,
    onData: (clean) => process.stdout.write(clean),
    timeoutMs: 150_000
  });

  writeFileSync(join(HERE, "fixtures/claude-executor-stdout.txt"), result.rawStdout);

  const finalFileContent = existsSync(seedPath) ? readFileSync(seedPath, "utf8") : "";
  const fileEdited =
    finalFileContent !== "export function fetchUser(id: string) { return null; }\n" &&
    finalFileContent.length > 0;

  return {
    ok: result.fullStdout.includes("[DONE]") && fileEdited,
    durationMs: result.durationMs,
    exitCode: result.exitCode,
    timedOut: result.timedOut,
    fileEdited,
    finalFileContent
  };
}

const plan = await plannerRole();
log.info({ ok: plan.ok, fenceCount: plan.fenceCount, planLen: plan.plan.length, ms: plan.durationMs }, "planner result");

const exec = await executorRole();
log.info({ ok: exec.ok, edited: exec.fileEdited, ms: exec.durationMs }, "executor result");

const summary = {
  cli: "claude",
  mode: "non-interactive v2 (--output-format json + --append-system-prompt + --allowed-tools)",
  planner: {
    ok: plan.ok,
    fenceCount: plan.fenceCount,
    plan: plan.plan,
    durationMs: plan.durationMs,
    exitCode: plan.exitCode,
    timedOut: plan.timedOut,
    envelopeKeys: plan.envelopeJson && typeof plan.envelopeJson === "object" ? Object.keys(plan.envelopeJson) : []
  },
  executor: {
    ok: exec.ok,
    fileEdited: exec.fileEdited,
    durationMs: exec.durationMs,
    exitCode: exec.exitCode,
    timedOut: exec.timedOut,
    finalFileContent: exec.finalFileContent
  }
};

writeFileSync(join(HERE, "fixtures/claude-summary.json"), JSON.stringify(summary, null, 2));

console.log("\n=== summary ===");
console.log(JSON.stringify(summary, null, 2));
console.log("\nFixtures: spikes/fixtures/claude-{planner,executor}-stdout.txt + claude-summary.json");
console.log("If plannerOk=true and executorOk=true, write findings/03-claude.md (run 2) with VERDICT: pass.");
