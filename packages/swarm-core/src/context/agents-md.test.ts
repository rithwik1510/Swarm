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

test("loadAgentsMd: truncates content to a byte cap when content uses multi-byte UTF-8", () => {
  const dir = mkdtempSync(join(tmpdir(), "swarm-agents-md-"));
  // 3-byte Hiragana character "あ" × 2000 = 6000 bytes (well over 4096).
  const multibyte = "あ".repeat(2000);
  writeFileSync(join(dir, "AGENTS.md"), multibyte);
  const out = loadAgentsMd(dir);
  // The truncated body (before the marker) must be ≤ AGENTS_MD_MAX_BYTES bytes.
  const markerIdx = out.indexOf("[truncated by swarm");
  expect(markerIdx).toBeGreaterThan(0);
  const body = out.slice(0, markerIdx);
  expect(Buffer.byteLength(body, "utf8")).toBeLessThanOrEqual(AGENTS_MD_MAX_BYTES);
});
