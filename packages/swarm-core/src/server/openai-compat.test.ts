import { test, expect } from "bun:test";
import {
  encodeChunk,
  encodeDoneMarker,
  parseChatRequest,
  type ChatRequest
} from "./openai-compat.ts";

test("encodeChunk emits valid SSE for a text delta", () => {
  const chunk = encodeChunk({
    id: "chatcmpl-1",
    model: "swarm/conductor",
    choices: [
      { index: 0, delta: { content: "hello" }, finish_reason: null }
    ]
  });
  expect(chunk).toStartWith("data: ");
  expect(chunk).toEndWith("\n\n");
  const body = chunk.slice("data: ".length, -2);
  const parsed = JSON.parse(body);
  expect(parsed.id).toBe("chatcmpl-1");
  expect(parsed.object).toBe("chat.completion.chunk");
  expect(parsed.model).toBe("swarm/conductor");
  expect(parsed.choices[0].delta.content).toBe("hello");
  expect(parsed.choices[0].finish_reason).toBeNull();
});

test("encodeChunk emits role=assistant on the first chunk", () => {
  const chunk = encodeChunk({
    id: "chatcmpl-1",
    model: "swarm/conductor",
    choices: [
      { index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }
    ]
  });
  const body = JSON.parse(chunk.slice("data: ".length, -2));
  expect(body.choices[0].delta.role).toBe("assistant");
});

test("encodeChunk supports finish_reason=stop", () => {
  const chunk = encodeChunk({
    id: "chatcmpl-1",
    model: "swarm/conductor",
    choices: [
      { index: 0, delta: {}, finish_reason: "stop" }
    ]
  });
  const body = JSON.parse(chunk.slice("data: ".length, -2));
  expect(body.choices[0].finish_reason).toBe("stop");
});

test("encodeDoneMarker emits the canonical [DONE] line", () => {
  expect(encodeDoneMarker()).toBe("data: [DONE]\n\n");
});

test("parseChatRequest extracts the latest user message", () => {
  const body = JSON.stringify({
    model: "swarm/conductor",
    messages: [
      { role: "system", content: "you are helpful" },
      { role: "user", content: "first task" },
      { role: "assistant", content: "ok" },
      { role: "user", content: "rename foo to bar" }
    ],
    stream: true
  });
  const parsed = parseChatRequest(body);
  expect(parsed.userTask).toBe("rename foo to bar");
  expect(parsed.stream).toBe(true);
  expect(parsed.model).toBe("swarm/conductor");
});

test("parseChatRequest handles non-streaming requests (stream undefined)", () => {
  const body = JSON.stringify({
    model: "swarm/conductor",
    messages: [{ role: "user", content: "do x" }]
  });
  const parsed = parseChatRequest(body);
  expect(parsed.stream).toBe(false);
  expect(parsed.userTask).toBe("do x");
});

test("parseChatRequest throws on missing user message", () => {
  const body = JSON.stringify({
    model: "swarm/conductor",
    messages: [{ role: "system", content: "no user here" }]
  });
  expect(() => parseChatRequest(body)).toThrow(/no user message/i);
});

test("parseChatRequest detects mode=conductor for swarm/conductor model", () => {
  const r = parseChatRequest(JSON.stringify({
    model: "swarm/conductor",
    messages: [{ role: "user", content: "hi" }]
  }));
  expect(r.mode).toBe("conductor");
});

test("parseChatRequest detects mode=claude-cli for swarm/claude-cli model", () => {
  const r = parseChatRequest(JSON.stringify({
    model: "swarm/claude-cli",
    messages: [{ role: "user", content: "hi" }]
  }));
  expect(r.mode).toBe("claude-cli");
});

test("parseChatRequest defaults mode=conductor for any unknown model", () => {
  const r = parseChatRequest(JSON.stringify({
    model: "swarm/whatever",
    messages: [{ role: "user", content: "hi" }]
  }));
  expect(r.mode).toBe("conductor");
});
