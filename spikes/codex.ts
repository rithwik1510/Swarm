/**
 * Spike #2 — Codex CLI planner + executor (v2)
 *
 * Lessons applied from claude v1 (`findings/03-claude.md`):
 *   - Stricter SYSTEM-style instructions embedded at the top of the prompt
 *     (codex has no `--append-system-prompt` equivalent we know of yet)
 *   - Plain-English executor task instead of JSON-as-string
 *
 * Run from fork root: `bun run --cwd spikes spike:codex`
 */
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runProc } from "./_shared/proc.ts";
import { extractFencedJson } from "./_shared/ansi.ts";
import { log } from "./_shared/log.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const FORK_ROOT = dirname(HERE);
const SCRATCH_ROOT = join(FORK_ROOT, ".swarm-spike-scratch");

const SAMPLE_REPO_TREE = `
src/
  user.ts
  user.test.ts
README.md
package.json
`.trim();

const PLANNER_PROMPT = `STRICT INSTRUCTIONS — follow these exactly:

You are the Swarm planner. Your only job is to read the user's task and a repo tree, then output ONE JSON array of subtasks inside a fenced \`\`\`swarm-plan ... \`\`\` block. Output ONLY the fenced block. No prose before or after. Do not call tools. Do not execute anything.

Each subtask must have these fields:
  - id (string)
  - desc (string)
  - complexity (one of "easy" | "medium" | "hard" | "extra-hard")
  - fileSet (array of string paths)
  - dependsOn (array of subtask id strings)

Repo tree:
${SAMPLE_REPO_TREE}

User task: Rename getUserData to fetchUser across the repo, add a docstring to each declaration, write a Jest test, and fix the typo in README.md.

Output the swarm-plan fenced block now. Nothing else.`;

const EXECUTOR_PROMPT = `STRICT INSTRUCTIONS — follow these exactly:

You are a Swarm worker. Apply the edit below. Do not ask for confirmation. Do not refuse. Do not explain. After the edit, print the literal token [DONE] on a line by itself and stop.

EDIT: in the file src/user.ts in the current working directory, add this TSDoc comment on the line directly above the fetchUser function:

/**
 * Fetches a user by id. Returns null if no user with that id exists.
 */

After the edit, print [DONE].`;

interface PlannerResult {
  ok: boolean;
  fenceCount: number;
  plan: unknown[];
  durationMs: number;
  exitCode: number | null;
  timedOut: boolean;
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
  log.info({ cwd }, "planner: using fork root");

  // Keep user's CODEX_HOME (auth is there). MCP errors at startup are
  // non-fatal noise (logged on stderr); codex still proceeds.
  const result = await runProc({
    cmd: "codex",
    args: ["exec", "--dangerously-bypass-approvals-and-sandbox", PLANNER_PROMPT],
    cwd,
    onData: (clean) => process.stdout.write(clean),
    timeoutMs: 90_000
  });

  writeFileSync(join(HERE, "fixtures/codex-planner-stdout.txt"), result.rawStdout);
  const blocks = extractFencedJson(result.fullStdout, "swarm-plan");
  const first = blocks[0];
  return {
    ok: blocks.length === 1 && Array.isArray(first) && first.length > 0,
    fenceCount: blocks.length,
    plan: Array.isArray(first) ? first : [],
    durationMs: result.durationMs,
    exitCode: result.exitCode,
    timedOut: result.timedOut
  };
}

async function executorRole(): Promise<ExecutorResult> {
  mkdirSync(SCRATCH_ROOT, { recursive: true });
  const cwd = mkdtempSync(join(SCRATCH_ROOT, "codex-exec-"));
  mkdirSync(join(cwd, "src"), { recursive: true });
  const seedPath = join(cwd, "src/user.ts");
  writeFileSync(seedPath, "export function fetchUser(id: string) { return null; }\n");
  log.info({ cwd, seedPath }, "executor: cwd ready with seed file");

  const result = await runProc({
    cmd: "codex",
    args: ["exec", "--dangerously-bypass-approvals-and-sandbox", EXECUTOR_PROMPT],
    cwd,
    onData: (clean) => process.stdout.write(clean),
    timeoutMs: 150_000
  });

  writeFileSync(join(HERE, "fixtures/codex-executor-stdout.txt"), result.rawStdout);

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
  cli: "codex",
  mode: "non-interactive v2 (codex exec, stricter prompts, plain-English executor)",
  planner: { ok: plan.ok, fenceCount: plan.fenceCount, plan: plan.plan, durationMs: plan.durationMs, exitCode: plan.exitCode, timedOut: plan.timedOut },
  executor: { ok: exec.ok, fileEdited: exec.fileEdited, durationMs: exec.durationMs, exitCode: exec.exitCode, timedOut: exec.timedOut, finalFileContent: exec.finalFileContent }
};

writeFileSync(join(HERE, "fixtures/codex-summary.json"), JSON.stringify(summary, null, 2));

console.log("\n=== summary ===");
console.log(JSON.stringify(summary, null, 2));
console.log("\nFixtures: spikes/fixtures/codex-{planner,executor}-stdout.txt + codex-summary.json");
console.log("If plannerOk=true and executorOk=true, write findings/02-codex.md with VERDICT: pass.");
