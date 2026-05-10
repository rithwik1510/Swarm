import { test, expect } from "bun:test";
import { serveSwarm } from "./serve.ts";
import { newId } from "../ipc/id.ts";
import type { Update } from "../ipc/types.ts";

async function* fakeUpdates(): AsyncIterable<Update> {
  yield { type: "session_started", sessionId: "s1", userTask: "test task" };
  yield { type: "frontier_msg", chunk: "Hello from swarm.\n" };
  yield { type: "session_done", sessionId: "s1", totalCostUsd: 0.01 };
}

test("serveSwarm: starts on a free port and stops cleanly", async () => {
  const handle = serveSwarm({
    port: 0, // OS picks a free port
    runConductor: async (_userTask, _signal) => fakeUpdates()
  });
  expect(handle.port).toBeGreaterThan(0);
  handle.stop();
});

test("serveSwarm: POST /v1/chat/completions returns OpenAI-shaped SSE stream", async () => {
  const handle = serveSwarm({
    port: 0,
    runConductor: async (_userTask, _signal) => fakeUpdates()
  });
  try {
    const resp = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "swarm/conductor",
        stream: true,
        messages: [{ role: "user", content: "test task" }]
      })
    });
    expect(resp.status).toBe(200);
    expect(resp.headers.get("content-type") ?? "").toContain("text/event-stream");
    const text = await resp.text();
    expect(text).toContain("data: ");
    expect(text).toContain("Hello from swarm");
    expect(text).toContain("\"finish_reason\":\"stop\"");
    expect(text.trimEnd()).toEndWith("data: [DONE]");
  } finally {
    handle.stop();
  }
});

test("serveSwarm: invalid JSON body returns 400", async () => {
  const handle = serveSwarm({
    port: 0,
    runConductor: async () => fakeUpdates()
  });
  try {
    const resp = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "not valid json"
    });
    expect(resp.status).toBe(400);
  } finally {
    handle.stop();
  }
});

test("serveSwarm: GET /v1/chat/completions returns 405", async () => {
  const handle = serveSwarm({
    port: 0,
    runConductor: async () => fakeUpdates()
  });
  try {
    const resp = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/completions`);
    expect(resp.status).toBe(405);
  } finally {
    handle.stop();
  }
});

test("serveSwarm: GET /v1/models lists swarm/conductor", async () => {
  const handle = serveSwarm({
    port: 0,
    runConductor: async () => fakeUpdates()
  });
  try {
    const resp = await fetch(`http://127.0.0.1:${handle.port}/v1/models`);
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { data: Array<{ id: string }> };
    expect(body.data.map((m) => m.id)).toContain("swarm/conductor");
  } finally {
    handle.stop();
  }
});

test("serveSwarm exposes a ready promise that resolves after bind", async () => {
  const handle = serveSwarm({
    port: 0,
    runConductor: async () => (async function* () {})()
  });
  try {
    await handle.ready;
    expect(handle.port).toBeGreaterThan(0);
  } finally {
    handle.stop();
  }
});

test("serveSwarm ready rejects when port already in use", async () => {
  const a = serveSwarm({ port: 0, runConductor: async () => (async function* () {})() });
  await a.ready;
  const taken = a.port;
  let err: unknown;
  const b = serveSwarm({ port: taken, runConductor: async () => (async function* () {})() });
  try {
    await b.ready;
  } catch (e) {
    err = e;
  }
  a.stop();
  b.stop();
  expect(err).toBeDefined();
  expect(String((err as Error).message)).toMatch(/in use|EADDRINUSE/i);
});

test("serveSwarm routes model=swarm/claude-cli to claude-relay (no Conductor)", async () => {
  let conductorCalled = false;
  const handle = serveSwarm({
    port: 0,
    runConductor: async () => {
      conductorCalled = true;
      return (async function* () {})();
    },
    runClaudeRelay: (userTask) => {
      async function* gen() {
        yield "data: " + JSON.stringify({
          id: "x", object: "chat.completion.chunk", model: "swarm/claude-cli",
          choices: [{ index: 0, delta: { content: `echo: ${userTask}` }, finish_reason: null }]
        }) + "\n\n";
        yield "data: [DONE]\n\n";
      }
      return gen();
    }
  });
  await handle.ready;
  try {
    const res = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "swarm/claude-cli",
        stream: true,
        messages: [{ role: "user", content: "hello" }]
      })
    });
    const body = await res.text();
    expect(body).toContain("echo: hello");
    expect(conductorCalled).toBe(false);
  } finally {
    handle.stop();
  }
});

test("serveSwarm sets idleTimeout >=120s so long planner calls are not killed", async () => {
  // We can't read Bun.serve config back directly, so test by behavior:
  // start a request whose first chunk lands after 12s. Default 10s would kill it.
  const handle = serveSwarm({
    port: 0,
    runConductor: async () => {
      async function* slow() {
        await new Promise(r => setTimeout(r, 12_000));
        yield { type: "session_done", sessionId: "s1", totalCostUsd: 0 } satisfies Update;
      }
      return slow();
    }
  });
  try {
    const res = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "swarm/conductor", stream: true, messages: [{ role: "user", content: "hi" }] })
    });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("data: [DONE]");
  } finally {
    handle.stop();
  }
}, 30_000);

test("client abort drops the stream within 1s even when conductor is hung on a slow generator", async () => {
  // Simulate a stuck conductor: the generator awaits a 30s timer before yielding
  // anything. Without the Promise.race-against-abort fix, the response body
  // would stay open for the full 30s. With the fix, the cancel() handler fires
  // ac.abort(), the abortPromise wins the race, and the stream closes fast.
  const handle = serveSwarm({
    port: 0,
    runConductor: async () => {
      async function* hung(): AsyncGenerator<Update> {
        await new Promise((r) => setTimeout(r, 30_000));
        yield { type: "session_done", sessionId: "s", totalCostUsd: 0 };
      }
      return hung();
    }
  });
  await handle.ready;
  try {
    const ac = new AbortController();
    const start = Date.now();
    const reqPromise = fetch(`http://127.0.0.1:${handle.port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "swarm/conductor",
        stream: true,
        messages: [{ role: "user", content: "hi" }]
      }),
      signal: ac.signal
    });
    // Abort after 200ms — well before the 30s the generator waits.
    setTimeout(() => ac.abort(), 200);
    let aborted = false;
    try {
      const res = await reqPromise;
      // If we somehow got a response, drain it — in this case it should
      // close almost immediately since the body cancel propagates abort.
      await res.text();
    } catch (err) {
      aborted = (err as Error).name === "AbortError";
    }
    const elapsed = Date.now() - start;
    expect(aborted).toBe(true);
    // Allow some slack but well under the 30s blocked window.
    expect(elapsed).toBeLessThan(2_000);
  } finally {
    handle.stop();
  }
}, 10_000);
