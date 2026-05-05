import { test, expect } from "bun:test";
import { resolveAdapters, type ResolveEnv } from "./resolve.ts";
import { defaultConfig } from "./config.ts";

test("resolveAdapters: cli=claude → ClaudeFrontier", () => {
  const cfg = defaultConfig();
  cfg.frontier.cli = "claude";
  const env: ResolveEnv = { OPENCODE_GO_API_KEY: undefined, hasClaude: true, hasCodex: false };
  const r = resolveAdapters(cfg, env);
  expect(r.frontier.constructor.name).toBe("ClaudeFrontier");
});

test("resolveAdapters: cli=codex → CodexFrontier", () => {
  const cfg = defaultConfig();
  cfg.frontier.cli = "codex";
  const env: ResolveEnv = { OPENCODE_GO_API_KEY: undefined, hasClaude: false, hasCodex: true };
  const r = resolveAdapters(cfg, env);
  expect(r.frontier.constructor.name).toBe("CodexFrontier");
});

test("resolveAdapters: cli=auto + claude on PATH → ClaudeFrontier", () => {
  const cfg = defaultConfig(); // cli: "auto"
  const env: ResolveEnv = { OPENCODE_GO_API_KEY: undefined, hasClaude: true, hasCodex: true };
  const r = resolveAdapters(cfg, env);
  expect(r.frontier.constructor.name).toBe("ClaudeFrontier");
});

test("resolveAdapters: cli=auto + only codex on PATH → CodexFrontier", () => {
  const cfg = defaultConfig();
  const env: ResolveEnv = { OPENCODE_GO_API_KEY: undefined, hasClaude: false, hasCodex: true };
  const r = resolveAdapters(cfg, env);
  expect(r.frontier.constructor.name).toBe("CodexFrontier");
});

test("resolveAdapters: cli=auto + neither installed → throws ResolveError with helpful message", () => {
  const cfg = defaultConfig();
  const env: ResolveEnv = { OPENCODE_GO_API_KEY: undefined, hasClaude: false, hasCodex: false };
  expect(() => resolveAdapters(cfg, env)).toThrow(/no frontier CLI found/i);
});

test("resolveAdapters: workers=auto + key set → OpenCodeGoBackend", () => {
  const cfg = defaultConfig();
  const env: ResolveEnv = { OPENCODE_GO_API_KEY: "sk-test", hasClaude: true, hasCodex: false };
  const r = resolveAdapters(cfg, env);
  expect(r.workerBackend.name).toBe("opencode_go");
});

test("resolveAdapters: workers=auto + no key → OllamaBackend", () => {
  const cfg = defaultConfig();
  const env: ResolveEnv = { OPENCODE_GO_API_KEY: undefined, hasClaude: true, hasCodex: false };
  const r = resolveAdapters(cfg, env);
  expect(r.workerBackend.name).toBe("ollama");
});

test("resolveAdapters: workers=opencode_go + no key → throws", () => {
  const cfg = defaultConfig();
  cfg.workers.defaultBackend = "opencode_go";
  const env: ResolveEnv = { OPENCODE_GO_API_KEY: undefined, hasClaude: true, hasCodex: false };
  expect(() => resolveAdapters(cfg, env)).toThrow(/OPENCODE_GO_API_KEY/);
});
