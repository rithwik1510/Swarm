import { test, expect } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadAgentsMd, AGENTS_MD_MAX_BYTES } from "./agents-md.ts";

test("loadAgentsMd: returns empty string when AGENTS.md is missing", () => {
  const dir = mkdtempSync(join(tmpdir(), "swarm-agents-md-"));
  expect(loadAgentsMd(dir)).toBe("");
});

test("loadAgentsMd: returns trimmed file content when present", () => {
  const dir = mkdtempSync(join(tmpdir(), "swarm-agents-md-"));
  writeFileSync(join(dir, "AGENTS.md"), "\n\n# Project\n\nUse 2-space indent.\n\n");
  expect(loadAgentsMd(dir)).toBe("# Project\n\nUse 2-space indent.");
});

test("loadAgentsMd: truncates content over the byte cap and adds marker", () => {
  const dir = mkdtempSync(join(tmpdir(), "swarm-agents-md-"));
  const huge = "x".repeat(AGENTS_MD_MAX_BYTES + 1000);
  writeFileSync(join(dir, "AGENTS.md"), huge);
  const out = loadAgentsMd(dir);
  expect(out.length).toBeLessThanOrEqual(AGENTS_MD_MAX_BYTES + 100); // +100 for marker
  expect(out).toContain("[truncated by swarm at 4096 bytes]");
});
