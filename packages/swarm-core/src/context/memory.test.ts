import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadMemory, appendMemory, MEMORY_MAX_BYTES } from "./memory.ts";

test("loadMemory: returns empty string when memory.md is missing", () => {
  const dir = mkdtempSync(join(tmpdir(), "swarm-memory-"));
  expect(loadMemory(dir)).toBe("");
});

test("appendMemory: creates .swarm/memory.md with the entry", () => {
  const dir = mkdtempSync(join(tmpdir(), "swarm-memory-"));
  appendMemory(dir, "## 2026-05-14 — first session\nDid the thing.\n");
  const got = readFileSync(join(dir, ".swarm", "memory.md"), "utf8");
  expect(got).toContain("first session");
  expect(got).toContain("Did the thing");
});

test("appendMemory: preserves prior entries", () => {
  const dir = mkdtempSync(join(tmpdir(), "swarm-memory-"));
  appendMemory(dir, "## entry 1\nfirst.\n");
  appendMemory(dir, "## entry 2\nsecond.\n");
  const got = readFileSync(join(dir, ".swarm", "memory.md"), "utf8");
  expect(got.indexOf("entry 1")).toBeLessThan(got.indexOf("entry 2"));
});

test("appendMemory: rotates oldest content when total exceeds MEMORY_MAX_BYTES", () => {
  const dir = mkdtempSync(join(tmpdir(), "swarm-memory-"));
  const big = "## old\n" + "x".repeat(MEMORY_MAX_BYTES);
  appendMemory(dir, big);
  appendMemory(dir, "## newest\nfresh entry");
  const got = readFileSync(join(dir, ".swarm", "memory.md"), "utf8");
  expect(got.length).toBeLessThanOrEqual(MEMORY_MAX_BYTES + 200); // +200 for last-append slack
  expect(got).toContain("## newest");
  expect(got).not.toContain("## old"); // oldest content dropped
});

test("appendMemory: writes atomically via temp file + rename", () => {
  // The smoke check: after a successful append, no leftover .swarm/memory.md.tmp
  const dir = mkdtempSync(join(tmpdir(), "swarm-memory-"));
  appendMemory(dir, "hello\n");
  expect(existsSync(join(dir, ".swarm", "memory.md"))).toBe(true);
  expect(existsSync(join(dir, ".swarm", "memory.md.tmp"))).toBe(false);
});

test("appendMemory: hard-trim fallback respects byte cap with multi-byte UTF-8", () => {
  const dir = mkdtempSync(join(tmpdir(), "swarm-memory-"));
  // Single huge entry with no headings to force the hard-trim path.
  const noHeading = "あ".repeat(2000); // ~6000 bytes
  appendMemory(dir, noHeading);
  const got = readFileSync(join(dir, ".swarm", "memory.md"), "utf8");
  expect(Buffer.byteLength(got, "utf8")).toBeLessThanOrEqual(MEMORY_MAX_BYTES + 100);
});
