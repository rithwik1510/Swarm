import { test, expect } from "bun:test";
import { preflightCheck } from "./preflight.ts";
import { defaultConfig } from "./config.ts";

test("preflightCheck returns ResolveEnv-shaped result", async () => {
  const r = await preflightCheck(defaultConfig());
  expect(typeof r.env.hasClaude).toBe("boolean");
  expect(typeof r.env.hasCodex).toBe("boolean");
  expect("ok" in r).toBe(true);
});

test("preflightCheck reports OPENCODE_GO_API_KEY presence", async () => {
  const prev = process.env.OPENCODE_GO_API_KEY;
  process.env.OPENCODE_GO_API_KEY = "sk-test";
  try {
    const r = await preflightCheck(defaultConfig());
    expect(r.env.OPENCODE_GO_API_KEY).toBe("sk-test");
  } finally {
    if (prev === undefined) delete process.env.OPENCODE_GO_API_KEY;
    else process.env.OPENCODE_GO_API_KEY = prev;
  }
});
