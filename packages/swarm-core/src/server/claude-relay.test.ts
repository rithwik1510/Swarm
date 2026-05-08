import { describe, expect, test } from "bun:test";
import { relayClaudeToSSE } from "./claude-relay.ts";

describe("relayClaudeToSSE", () => {
  test("yields role chunk, content chunks, finish chunk, [DONE]", async () => {
    const fakeSpawn = (_argv: string[]) => {
      async function* lines() {
        yield "Hello, ";
        yield "world.";
      }
      return lines();
    };
    const out: string[] = [];
    for await (const chunk of relayClaudeToSSE("hi", { id: "test", model: "swarm/claude-cli", spawn: fakeSpawn })) {
      out.push(chunk);
    }
    const all = out.join("");
    expect(all).toContain('"role":"assistant"');
    expect(all).toContain("Hello, ");
    expect(all).toContain("world.");
    expect(all).toContain('"finish_reason":"stop"');
    expect(all.endsWith("data: [DONE]\n\n")).toBe(true);
  });

  test("emits an error chunk if claude exits nonzero", async () => {
    const fakeSpawn = (_argv: string[]) => {
      async function* lines(): AsyncGenerator<string> {
        throw new Error("claude exited 1: not authenticated");
      }
      return lines();
    };
    const out: string[] = [];
    for await (const chunk of relayClaudeToSSE("hi", { id: "test", model: "swarm/claude-cli", spawn: fakeSpawn })) {
      out.push(chunk);
    }
    const all = out.join("");
    expect(all).toContain("not authenticated");
    expect(all.endsWith("data: [DONE]\n\n")).toBe(true);
  });
});
