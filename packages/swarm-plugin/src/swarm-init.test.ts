import { test, expect } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectProjectType, renderStarterAgentsMd } from "./swarm-init.ts";

function freshDir(): string {
  return mkdtempSync(join(tmpdir(), "swarm-init-"));
}

test("detectProjectType: returns 'node' when package.json exists", () => {
  const dir = freshDir();
  writeFileSync(join(dir, "package.json"), "{}");
  expect(detectProjectType(dir)).toBe("node");
});

test("detectProjectType: returns 'python' when pyproject.toml exists", () => {
  const dir = freshDir();
  writeFileSync(join(dir, "pyproject.toml"), "");
  expect(detectProjectType(dir)).toBe("python");
});

test("detectProjectType: returns 'rust' when Cargo.toml exists", () => {
  const dir = freshDir();
  writeFileSync(join(dir, "Cargo.toml"), "");
  expect(detectProjectType(dir)).toBe("rust");
});

test("detectProjectType: returns 'generic' when no signal files exist", () => {
  const dir = freshDir();
  expect(detectProjectType(dir)).toBe("generic");
});

test("renderStarterAgentsMd: node project mentions npm/bun commands", () => {
  const out = renderStarterAgentsMd("node");
  expect(out).toContain("# Project");
  expect(out).toMatch(/bun test|npm test/);
});

test("renderStarterAgentsMd: python project mentions pytest", () => {
  const out = renderStarterAgentsMd("python");
  expect(out).toContain("pytest");
});

test("detectProjectType: package.json takes priority over Cargo.toml when both present", () => {
  const dir = freshDir();
  writeFileSync(join(dir, "package.json"), "{}");
  writeFileSync(join(dir, "Cargo.toml"), "");
  expect(detectProjectType(dir)).toBe("node");
});
