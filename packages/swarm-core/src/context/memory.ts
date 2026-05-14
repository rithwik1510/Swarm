import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";

export const MEMORY_MAX_BYTES = 4096;
const MEMORY_DIR = ".swarm";
const MEMORY_FILE = "memory.md";

/** Path to <repoRoot>/.swarm/memory.md. Stable; doesn't depend on swarmHome. */
function memoryPath(repoRoot: string): string {
  return join(repoRoot, MEMORY_DIR, MEMORY_FILE);
}

/**
 * Read the rolling session memory for the project at repoRoot. Returns ""
 * if the file is missing.
 *
 * Per the 2026 agent-memory pattern (Anthropic's file-system memory in Opus
 * 4.7; Mem0/Letta frameworks): memory is a separate, durable artifact from
 * conversation context. swarm writes a 4-line summary after every session
 * and reads the rolling content into the next session's planner prompt so
 * "continue yesterday's project" works without re-explaining.
 */
export function loadMemory(repoRoot: string): string {
  const path = memoryPath(repoRoot);
  if (!existsSync(path)) return "";
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return "";
  }
}

/**
 * Append a new entry to memory.md, atomic-write + rotate-oldest-on-overflow.
 *
 * Implementation: read current content, append the entry, if total exceeds
 * MEMORY_MAX_BYTES drop oldest entries (split on "\n## " headings,
 * drop from the front) until under cap, write to memory.md.tmp, rename to
 * memory.md. Rename is atomic on Windows/Linux/macOS for same-filesystem
 * targets, which .swarm/ always is.
 */
export function appendMemory(repoRoot: string, entry: string): void {
  const dir = join(repoRoot, MEMORY_DIR);
  mkdirSync(dir, { recursive: true });
  const target = memoryPath(repoRoot);
  const tmp = target + ".tmp";

  const prev = existsSync(target) ? readFileSync(target, "utf8") : "";
  const sep = prev.length > 0 && !prev.endsWith("\n") ? "\n" : "";
  let merged = prev + sep + entry;
  if (!merged.endsWith("\n")) merged += "\n";

  // Rotate oldest entries (sections delimited by "\n## ") until under cap.
  while (Buffer.byteLength(merged, "utf8") > MEMORY_MAX_BYTES) {
    const nextHeading = merged.indexOf("\n## ", 1);
    if (nextHeading < 0) {
      // No more section breaks; hard-trim from the front.
      // Slice by bytes to honour the cap for multi-byte UTF-8 content.
      // The leading .replace strips any U+FFFD that results from slicing
      // mid-character at the start boundary.
      const buf = Buffer.from(merged, "utf8");
      merged = buf.slice(buf.length - MEMORY_MAX_BYTES).toString("utf8").replace(/^�+/, "");
      break;
    }
    merged = merged.slice(nextHeading + 1); // drop everything before the next "## "
  }

  writeFileSync(tmp, merged, "utf8");
  renameSync(tmp, target);
}
