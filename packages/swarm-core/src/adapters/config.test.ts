import { test, expect } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, saveConfig, defaultConfig, type SwarmConfig } from "./config.ts";

test("defaultConfig returns a valid SwarmConfig", () => {
  const c = defaultConfig();
  expect(c.frontier.cli).toBe("auto");
  expect(c.frontier.claudeModel).toBe("sonnet");
  expect(c.workers.defaultBackend).toBe("auto");
  expect(c.workers.modelPriority.length).toBeGreaterThan(0);
});

test("loadConfig returns defaults when file does not exist", async () => {
  const home = mkdtempSync(join(tmpdir(), "cfg-"));
  const c = await loadConfig(home);
  expect(c.frontier.cli).toBe("auto");
});

test("saveConfig + loadConfig round-trip", async () => {
  const home = mkdtempSync(join(tmpdir(), "cfg-"));
  const c: SwarmConfig = {
    frontier: { cli: "claude", claudeModel: "sonnet", codexModel: "" },
    workers: { defaultBackend: "ollama", modelPriority: ["qwen3-coder-7b"], openCodeGoBaseUrl: "https://opencode.ai/zen/v1" }
  };
  await saveConfig(home, c);
  const loaded = await loadConfig(home);
  expect(loaded.frontier.cli).toBe("claude");
  expect(loaded.workers.defaultBackend).toBe("ollama");
  expect(loaded.workers.modelPriority).toEqual(["qwen3-coder-7b"]);
});

test("loadConfig tolerates missing keys (merges with defaults)", async () => {
  const home = mkdtempSync(join(tmpdir(), "cfg-"));
  await saveConfig(home, { frontier: { cli: "codex" } } as unknown as SwarmConfig);
  const c = await loadConfig(home);
  expect(c.frontier.cli).toBe("codex");
  expect(c.frontier.claudeModel).toBe("sonnet"); // default filled
  expect(c.workers.defaultBackend).toBe("auto"); // default filled
});

test("loadConfig: verifyCommand and verifyTimeoutMs are optional", async () => {
  const dir = mkdtempSync(join(tmpdir(), "swarm-cfg-"));
  writeFileSync(join(dir, "config.json"), JSON.stringify({ frontier: { cli: "claude" } }));
  const cfg = await loadConfig(dir);
  expect(cfg.verifyCommand).toBeUndefined();
  expect(cfg.verifyTimeoutMs).toBeUndefined();
});

test("loadConfig: verifyCommand round-trips from config.json", async () => {
  const dir = mkdtempSync(join(tmpdir(), "swarm-cfg-"));
  writeFileSync(join(dir, "config.json"), JSON.stringify({
    frontier: { cli: "claude" },
    verifyCommand: "bun test",
    verifyTimeoutMs: 30000
  }));
  const cfg = await loadConfig(dir);
  expect(cfg.verifyCommand).toBe("bun test");
  expect(cfg.verifyTimeoutMs).toBe(30000);
});
