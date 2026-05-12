import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureSwarmProviderInConfig, removeSwarmProviderFromConfig } from "./swarm-config-bootstrap";

// The module reads HOME via os.homedir(). We can't easily inject a test home,
// so we redirect HOME / USERPROFILE to a temp dir before each test and restore
// after. This is the cleanest way to exercise the file-on-disk paths without
// refactoring the prod code to take a path injection.
let realHome: string | undefined;
let realUserProfile: string | undefined;
let tmpHome: string;

beforeEach(() => {
  tmpHome = mkdtempSync(join(tmpdir(), "swarm-cfg-test-"));
  realHome = process.env.HOME;
  realUserProfile = process.env.USERPROFILE;
  process.env.HOME = tmpHome;
  process.env.USERPROFILE = tmpHome;
});

afterEach(() => {
  if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome;
  if (realUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = realUserProfile;
  try { rmSync(tmpHome, { recursive: true, force: true }); } catch { /* ignore */ }
});

const cfgPath = () => join(tmpHome, ".config", "swarm", "opencode.json");

describe("removeSwarmProviderFromConfig — self-healing config", () => {
  test("REGRESSION: strips the swarm entry written by ensure (the loop breaker)", async () => {
    // Setup mirrors what plugin init does on a previously-successful boot:
    // ensure() writes the swarm entry pointing at 127.0.0.1:7777.
    await ensureSwarmProviderInConfig(7777);
    const before = JSON.parse(readFileSync(cfgPath(), "utf8"));
    expect(before.provider?.swarm?.options?.baseURL).toBe("http://127.0.0.1:7777/v1");

    // The next bun dev's bind fails. Plugin calls removeSwarmProviderFromConfig.
    // Without this call, OpenCode reads the stale entry on its next boot,
    // dispatches every chat to the dead URL, and the user sees "Cannot connect
    // to API" with exponential backoff retries forever.
    await removeSwarmProviderFromConfig();

    const after = JSON.parse(readFileSync(cfgPath(), "utf8"));
    expect(after.provider?.swarm).toBeUndefined();
  });

  test("preserves OTHER provider entries — only strips swarm", async () => {
    // User has anthropic configured manually; we must not nuke their config.
    const dir = join(tmpHome, ".config", "swarm");
    require("node:fs").mkdirSync(dir, { recursive: true });
    writeFileSync(
      cfgPath(),
      JSON.stringify({
        provider: {
          anthropic: { options: { apiKey: "sk-user-key" } },
          swarm: { npm: "@ai-sdk/openai-compatible", options: { baseURL: "http://127.0.0.1:7777/v1" } }
        }
      }),
      "utf8"
    );

    await removeSwarmProviderFromConfig();

    const after = JSON.parse(readFileSync(cfgPath(), "utf8"));
    expect(after.provider?.swarm).toBeUndefined();
    expect(after.provider?.anthropic?.options?.apiKey).toBe("sk-user-key");
  });

  test("drops empty provider object when swarm was the only entry", async () => {
    await ensureSwarmProviderInConfig(7777);
    await removeSwarmProviderFromConfig();
    const after = JSON.parse(readFileSync(cfgPath(), "utf8"));
    expect(after.provider).toBeUndefined();
  });

  test("idempotent — no-op when swarm entry already absent", async () => {
    const dir = join(tmpHome, ".config", "swarm");
    require("node:fs").mkdirSync(dir, { recursive: true });
    writeFileSync(cfgPath(), JSON.stringify({ provider: { anthropic: {} } }), "utf8");

    await removeSwarmProviderFromConfig();
    await removeSwarmProviderFromConfig();

    const after = JSON.parse(readFileSync(cfgPath(), "utf8"));
    expect(after.provider?.anthropic).toBeDefined();
  });

  test("no-op when config file does not exist", async () => {
    expect(existsSync(cfgPath())).toBe(false);
    await expect(removeSwarmProviderFromConfig()).resolves.toBeUndefined();
    expect(existsSync(cfgPath())).toBe(false);
  });

  test("no-op when config file is corrupt — does NOT delete user data", async () => {
    const dir = join(tmpHome, ".config", "swarm");
    require("node:fs").mkdirSync(dir, { recursive: true });
    writeFileSync(cfgPath(), "{not valid json", "utf8");

    await removeSwarmProviderFromConfig();

    // File untouched.
    expect(readFileSync(cfgPath(), "utf8")).toBe("{not valid json");
  });
});
