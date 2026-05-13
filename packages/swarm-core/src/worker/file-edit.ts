import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join, isAbsolute, relative } from "node:path";
import type { WorkerTask } from "./types.ts";
import type { Subtask } from "../frontier/types.ts";

/**
 * v0 worker file-edit protocol:
 *
 *   1. Worker reads each file in `task.fileSet` from the worktree (if it
 *      exists) and packs the contents into the LLM prompt.
 *   2. LLM responds with one or more fenced blocks of the form:
 *           ```file:<path>
 *           <full new file contents>
 *           ```
 *      The path is relative to `task.worktreePath`.
 *   3. Worker writes each fenced block to disk inside the worktree.
 *   4. Conductor (later) runs `git diff` to capture the patch.
 *
 * This is intentionally simpler than diff-generation. Small models can
 * produce a full file but produce mangled unified diffs.
 */

export const WORKER_SYSTEM = `You are a Swarm worker. You receive a task and the current contents of files in scope. Apply the change. Output ONLY the new contents of every file you modified, each as a fenced block of the form:

\`\`\`file:<relative-path>
<full new file contents>
\`\`\`

If you only need to modify some files, only output blocks for those files. Do not output blocks for files you did not change. Do not include any prose outside the fenced blocks.`;

export interface WorkerPromptInput {
  task: WorkerTask;
  /** File contents read from disk before the LLM call. */
  files: Array<{ path: string; content: string }>;
  contextBrief?: string;
  /** AGENTS.md content from repo root (optional, empty string if absent). */
  agentsMd?: string;
  /** .swarm/memory.md rolling summary (optional, empty string if absent). */
  memory?: string;
}

export function buildWorkerUserMessage(input: WorkerPromptInput): string {
  const filesBlock = input.files
    .map(
      (f) => `\`\`\`file:${f.path}
${f.content}
\`\`\``
    )
    .join("\n\n");

  const sections: string[] = [];

  // Project context: AGENTS.md (conventions) + memory.md (past sessions).
  // The worker sees these BEFORE the contextBrief so it understands the
  // project shape before the current-session subtask plan.
  const ctx: string[] = [];
  if (input.agentsMd && input.agentsMd.length > 0) {
    ctx.push(`<project_conventions>\n${input.agentsMd}\n</project_conventions>`);
  }
  if (input.memory && input.memory.length > 0) {
    ctx.push(`<project_memory>\n${input.memory}\n</project_memory>`);
  }
  if (ctx.length > 0) sections.push(ctx.join("\n\n"));

  if (input.contextBrief) sections.push(input.contextBrief);

  sections.push(`Task: ${input.task.desc}`);
  sections.push(
    `Files in scope (current contents):\n\n${filesBlock || "(no existing files in scope — create new ones if needed)"}`
  );
  sections.push(`Apply the change. Output the new file contents as fenced blocks.`);

  return sections.join("\n\n");
}

/** Read the current file-set contents from the worktree (missing files are skipped). */
export function readWorkerFiles(task: WorkerTask): Array<{ path: string; content: string }> {
  const out: Array<{ path: string; content: string }> = [];
  for (const rel of task.fileSet) {
    const abs = join(task.worktreePath, rel);
    if (existsSync(abs)) {
      out.push({ path: rel, content: readFileSync(abs, "utf8") });
    }
  }
  return out;
}

const FILE_FENCE_RE = /```file:([^\n\r]+?)\s*\n([\s\S]*?)```/g;

/**
 * Parse `file:<path>` fenced blocks out of an LLM response and write them
 * inside the worktree. Returns the list of relative paths written.
 *
 * Refuses paths that escape the worktree (`..`) or are absolute, to keep
 * the worker contained inside its assigned worktree.
 */
export function applyWorkerOutput(workerOutput: string, worktreePath: string): string[] {
  const written: string[] = [];
  let m: RegExpExecArray | null;
  FILE_FENCE_RE.lastIndex = 0;
  while ((m = FILE_FENCE_RE.exec(workerOutput)) !== null) {
    const rel = m[1].trim();
    const content = m[2];
    if (isAbsolute(rel)) continue;
    const abs = join(worktreePath, rel);
    const rebased = relative(worktreePath, abs);
    if (rebased.startsWith("..")) continue; // path traversal guard
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
    written.push(rel);
  }
  return written;
}

export interface ContextBriefOpts {
  userTask: string;
  allSubtasks: Subtask[];
  completedIds: Set<string>;
}

export function buildContextBrief(opts: ContextBriefOpts): string {
  const lines: string[] = [
    `## Overall task`,
    opts.userTask,
    ``,
    `## Plan (${opts.allSubtasks.length} subtasks)`
  ];
  for (const sub of opts.allSubtasks) {
    const status = opts.completedIds.has(sub.id) ? "COMPLETED" : "pending";
    lines.push(`- [${status}] ${sub.id}: ${sub.desc}`);
  }
  return lines.join("\n");
}

export interface OssFeedbackEntry {
  subtask: Subtask;
  filesChanged: string[];
}

export interface FrontierOssFeedbackOpts {
  completedSinceLastFrontierCall: OssFeedbackEntry[];
}

export function buildFrontierOssFeedback(opts: FrontierOssFeedbackOpts): string {
  if (opts.completedSinceLastFrontierCall.length === 0) return "";
  const lines = [`[Swarm: OSS worker completed the following since your last call:]`];
  for (const entry of opts.completedSinceLastFrontierCall) {
    const files = entry.filesChanged.length > 0 ? entry.filesChanged.join(", ") : "no files written";
    lines.push(`  - ${entry.subtask.id}: ${entry.subtask.desc} → ${files}`);
  }
  lines.push(`These changes are already applied to staging and visible in your worktree files.`);
  return lines.join("\n");
}
