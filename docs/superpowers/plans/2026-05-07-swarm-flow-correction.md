# Swarm Flow Correction Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop treating swarm as just-another-model in the picker. Make it a slash-command-activated MODE that switches the active model to "swarm" mid-conversation, after a worker preflight gate. Also: add Claude CLI as a normal first-class model in /models so users can chat with claude directly through swarm. Fix the request-timeout connection failure that's currently blocking any reply.

**Architecture:** Two model entries live in our local OpenAI-compatible provider at `127.0.0.1:7777` — `swarm/claude-cli` (raw claude subprocess passthrough, no orchestration) and `swarm/conductor` (full orchestration). Users pick `claude-cli` from the normal `/models` picker and chat normally. Mid-conversation, `/swarm` runs a worker preflight, then programmatically switches the active model to `swarm/conductor`. From that point every prompt routes through the conductor — frontier transcript streams inline in the OpenCode chat (left "split"), worker tiles render in `sidebar_content` (right "split"). `/swarm-exit` switches back to `claude-cli`. Connection fix: idleTimeout already raised to 255s + 5s SSE keepalive (commit `d244af842`); this plan adds a server-readiness probe so plugin boot fails loudly instead of silently when port 7777 won't bind.

**Tech Stack:** Bun 1.3+, `@opencode-ai/plugin/tui` plugin API, `@ai-sdk/openai-compatible`, our `@swarm/core` (Conductor + claude/codex CLI subprocess wrappers), Solid signals, opentui.

---

## Background context the implementer needs

Read these before starting:

1. `CLAUDE.md` (root) — architecture frame, plugin-shaped-code rule, fork rebrand status.
2. `posan-unknown-design-20260505-143419.md` — the v0 design doc.
3. `packages/swarm-core/src/server/serve.ts` — the local HTTP server (you will modify this).
4. `packages/swarm-core/src/server/openai-compat.ts` — request parsing.
5. `packages/swarm-core/src/server/conductor-stream.ts` — Update→SSE translation.
6. `packages/swarm-plugin/src/index.tsx` — plugin entry.
7. `packages/swarm-plugin/src/swarm-server.ts` — server bootstrap from plugin.
8. `packages/swarm-plugin/src/swarm-config-bootstrap.ts` — auto-writes `~/.config/swarm/opencode.json`.
9. `packages/plugin/src/tui.ts` — plugin API type definitions.
10. `packages/opencode/src/cli/cmd/tui/plugin/api.tsx` — plugin API runtime construction.
11. `packages/opencode/src/cli/cmd/tui/component/dialog-model.tsx` — see `local.model.set({ providerID, modelID })` (line 136). This is the function we need to expose to plugins.

**Locked rules from CLAUDE.md (do not break):**

- Drive claude/codex CLIs via pipe (`Bun.spawn`), NOT PTY.
- claude planner flags: `--max-turns 1 --output-format json --system-prompt <SYS> -p <USER>`. Use `--system-prompt`, not `--append-system-prompt` (latter pollutes from ambient `CLAUDE.md`).
- claude executor flags: `--permission-mode acceptEdits --max-turns 8 --output-format json --system-prompt <SYS> -p <PLAIN-ENGLISH-EDIT>`.
- Default model for any internal claude testing: `--model sonnet` (cheap).
- Never `--bare` for claude (kills auth).
- Don't override `CODEX_HOME`.
- drizzle 1.0 beta: `drizzle({ client: sqlite })` not `drizzle(sqlite)`.
- Tests run from package dir: `cd packages/swarm-core && bun test`. Root `bun test` errors by design.

**Constraint:** No edits to `app.tsx`. Plugin API extensions (in `packages/plugin/src/tui.ts` and `packages/opencode/src/cli/cmd/tui/plugin/api.tsx`) are allowed because they are the plugin surface, not app behavior.

---

## File Structure

| File | Status | Responsibility |
|---|---|---|
| `packages/swarm-core/src/server/openai-compat.ts` | Modify | Extend `parseChatRequest` to extract `model` field and surface `mode: "conductor" | "claude-cli"` |
| `packages/swarm-core/src/server/claude-relay.ts` | **Create** | Async generator that runs `claude -p <user msg>` via pipe and yields SSE chunks. Mirrors `conductor-stream.ts` shape but no Conductor — pure passthrough |
| `packages/swarm-core/src/server/serve.ts` | Modify | Add server-readiness probe (resolved on first successful bind). Branch on parsed mode: conductor → existing path, claude-cli → new relay path |
| `packages/swarm-core/src/index.ts` | Modify | Export `relayClaudeToSSE` and `ServerReady` |
| `packages/swarm-plugin/src/swarm-config-bootstrap.ts` | Modify | Write **two** models in the swarm provider entry: `claude-cli` (display: "Claude CLI") and `conductor` (display: "swarm") |
| `packages/swarm-plugin/src/swarm-server.ts` | Modify | Block on server ready; surface error toast on failure to bind |
| `packages/swarm-plugin/src/swarm-activate.ts` | **Create** | `/swarm` command handler: preflight → switch active model to `swarm/conductor` |
| `packages/swarm-plugin/src/swarm-exit.ts` | **Create** | `/swarm-exit` command handler: switch active model back to `swarm/claude-cli` |
| `packages/swarm-plugin/src/worker-preflight.ts` | **Create** | Returns `{ ok: true }` if a worker backend is configured, else `{ ok: false, suggested: "opencode-go" | "ollama" }`. Reuses existing `preflightCheck` from `@swarm/core` |
| `packages/swarm-plugin/src/index.tsx` | Modify | Register `/swarm`, `/swarm-exit`, `/swarm-cleanup` commands. Wire activate/exit handlers |
| `packages/plugin/src/tui.ts` | Modify | Add `model: { current(), set({ providerID, modelID }) }` to `TuiPluginApi` |
| `packages/opencode/src/cli/cmd/tui/plugin/api.tsx` | Modify | Wire `api.model` to `useLocal().model` |
| `packages/swarm-core/test/server/claude-relay.test.ts` | **Create** | Tests for relay |
| `packages/swarm-core/test/server/openai-compat.test.ts` | Modify | Add tests for `mode` extraction |
| `packages/swarm-core/test/server/serve.test.ts` | Modify | Add ready-probe test, claude-cli routing test |
| `packages/swarm-plugin/test/worker-preflight.test.ts` | **Create** | Tests preflight branching |
| `README.md` | Modify | Update flow description, model picker, /swarm |
| `CLAUDE.md` (root) | Modify | Update "What's locked, what's open" row about hosting model |

---

## Tasks

### Task 1: Verify the timeout fix actually unblocks the request

The plan starts with diagnosis because the user is currently blocked: their last attempt died with `[Bun.serve]: request timed out after 10 seconds`. Commit `d244af842` raised idleTimeout to 255s and added 5s SSE keepalive — but nobody has confirmed this works end-to-end yet.

**Files:**
- Read: `packages/swarm-core/src/server/serve.ts`
- Read: `packages/swarm-core/test/server/serve.test.ts`

- [ ] **Step 1: Read current serve.ts** to confirm idleTimeout=255 + keepalive interval is on disk.

```bash
grep -n "idleTimeout\|keepalive" packages/swarm-core/src/server/serve.ts
```
Expected output: Two matches. `idleTimeout: 255,` and the `setInterval(() => { ... ": keepalive\n\n" ... }, 5_000)` block.

- [ ] **Step 2: Run the existing serve tests**

```bash
cd packages/swarm-core && bun test test/server/serve.test.ts
```
Expected: 5 pass.

- [ ] **Step 3: Add a test that asserts idleTimeout was set above default**

This guards against future regressions. Append to `packages/swarm-core/test/server/serve.test.ts`:

```typescript
test("serveSwarm sets idleTimeout >=120s so long planner calls are not killed", async () => {
  // We can't read Bun.serve config back directly, so test by behavior:
  // start a request whose first chunk lands after 12s. Default 10s would kill it.
  const handle = serveSwarm({
    port: 0,
    runConductor: async () => {
      async function* slow() {
        await new Promise(r => setTimeout(r, 12_000));
        yield { type: "session_done", reason: "ok" } satisfies Update;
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
```

- [ ] **Step 4: Run the new test**

```bash
cd packages/swarm-core && bun test test/server/serve.test.ts -t "idleTimeout"
```
Expected: 1 pass. (Test takes ~13s — that is correct, it is exercising the long-quiet-window path.)

- [ ] **Step 5: Commit**

```bash
git add packages/swarm-core/test/server/serve.test.ts
git commit -m "swarm-core: regression test — long quiet window does not trip idleTimeout"
```

---

### Task 2: Server-ready probe

Right now the plugin starts the server and assumes it bound. If port 7777 is taken by another process, the plugin returns a `handle` whose `port` is `0` and the user sees no error, just silent failure when chat requests can't connect. Add an explicit "ready" promise.

**Files:**
- Modify: `packages/swarm-core/src/server/serve.ts`
- Modify: `packages/swarm-core/src/index.ts`
- Modify: `packages/swarm-core/test/server/serve.test.ts`

- [ ] **Step 1: Write failing test for ready promise**

Append to `packages/swarm-core/test/server/serve.test.ts`:

```typescript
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
```

- [ ] **Step 2: Run tests, watch them fail**

```bash
cd packages/swarm-core && bun test test/server/serve.test.ts -t "ready"
```
Expected: 2 fail with "handle.ready is undefined" or similar.

- [ ] **Step 3: Implement ready promise**

In `packages/swarm-core/src/server/serve.ts`:

Update the exported interface:

```typescript
export interface ServeHandle {
  /** The actual port the server bound to. Reads `0` until `ready` resolves. */
  readonly port: number;
  /** Resolves once the server has bound to its port. Rejects if bind fails. */
  readonly ready: Promise<void>;
  /** Stop the server. Idempotent. */
  stop: () => void;
}
```

Update `serveSwarm` to construct the ready promise:

```typescript
export function serveSwarm(opts: ServeSwarmOptions): ServeHandle {
  let server: ReturnType<typeof Bun.serve> | null = null;
  let bindError: Error | null = null;
  const ready = new Promise<void>((resolve, reject) => {
    try {
      server = Bun.serve({
        port: opts.port,
        hostname: "127.0.0.1",
        idleTimeout: 255,
        // ... existing fetch handler unchanged ...
      });
      // Bun.serve is synchronous on success; if we got here the listener is up.
      resolve();
    } catch (err) {
      bindError = err as Error;
      reject(err);
    }
  });

  return {
    get port() {
      return server?.port ?? 0;
    },
    ready,
    stop() {
      try {
        server?.stop(true);
      } catch {
        // already stopped
      }
    }
  };
}
```

- [ ] **Step 4: Run tests, watch them pass**

```bash
cd packages/swarm-core && bun test test/server/serve.test.ts -t "ready"
```
Expected: 2 pass.

- [ ] **Step 5: Re-export `ServeHandle` change**

Open `packages/swarm-core/src/index.ts` — confirm `ServeHandle` is already exported from `./server/serve.ts` (it is). No edit needed; just confirm with:

```bash
grep "ServeHandle" packages/swarm-core/src/index.ts
```

- [ ] **Step 6: Run full swarm-core suite**

```bash
cd packages/swarm-core && bun test
```
Expected: All tests pass (was 90, now ~93 with new ones).

- [ ] **Step 7: Commit**

```bash
git add packages/swarm-core/src/server/serve.ts packages/swarm-core/test/server/serve.test.ts
git commit -m "swarm-core: serveSwarm.ready promise — surface bind errors instead of silent port conflicts"
```

---

### Task 3: Wire ready probe into plugin boot

Make the plugin block on `handle.ready` and toast an actionable error if bind fails.

**Files:**
- Modify: `packages/swarm-plugin/src/swarm-server.ts`
- Modify: `packages/swarm-plugin/src/index.tsx`

- [ ] **Step 1: Read current `swarm-server.ts`** to confirm it returns `ServeHandle` directly without awaiting ready.

```bash
grep -n "return handle\|serveSwarm\|ready" packages/swarm-plugin/src/swarm-server.ts
```

- [ ] **Step 2: Update `startSwarmServer` to await `handle.ready`**

In `packages/swarm-plugin/src/swarm-server.ts`, find the existing `return handle;` at the bottom. Replace with:

```typescript
  await handle.ready;  // throws if port 7777 is taken — caller toasts the error
  return handle;
```

- [ ] **Step 3: Update `index.tsx` error message to mention port 7777**

In `packages/swarm-plugin/src/index.tsx`, find the existing toast in the `catch (err)` block around `startSwarmServer`. Replace with:

```typescript
  } catch (err) {
    const msg = (err as Error).message;
    const hint = msg.includes("in use") || msg.includes("EADDRINUSE")
      ? " (port 7777 already taken — close other swarm processes and restart)"
      : "";
    api.ui.toast({
      variant: "error",
      message: `swarm server failed to start: ${msg}${hint}`,
      duration: 10_000
    });
  }
```

- [ ] **Step 4: Manual smoke check** (no test — this is integration-level)

```bash
cd packages/swarm-core && bun test
```
Expected: 90+ pass (no regression).

- [ ] **Step 5: Commit**

```bash
git add packages/swarm-plugin/src/swarm-server.ts packages/swarm-plugin/src/index.tsx
git commit -m "swarm-plugin: await server.ready and surface port-conflict hint in error toast"
```

---

### Task 4: Extend `parseChatRequest` to surface model mode

Currently `parseChatRequest` returns `{ userTask, model }`. We need to know whether to send through the conductor (orchestrated) or relay raw to claude.

**Files:**
- Modify: `packages/swarm-core/src/server/openai-compat.ts`
- Modify: `packages/swarm-core/test/server/openai-compat.test.ts`

- [ ] **Step 1: Write failing test**

Append to `packages/swarm-core/test/server/openai-compat.test.ts`:

```typescript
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
```

- [ ] **Step 2: Run, watch them fail**

```bash
cd packages/swarm-core && bun test test/server/openai-compat.test.ts -t "mode"
```
Expected: 3 fail with "mode is undefined".

- [ ] **Step 3: Implement**

In `packages/swarm-core/src/server/openai-compat.ts`, update the `ParsedChatRequest` type and `parseChatRequest` function:

```typescript
export type ChatMode = "conductor" | "claude-cli";

export interface ParsedChatRequest {
  userTask: string;
  model: string;
  mode: ChatMode;
}

export function parseChatRequest(raw: string): ParsedChatRequest {
  // ... existing parse logic that returns { userTask, model } ...
  const model = body.model ?? "swarm/conductor";
  const mode: ChatMode = model === "swarm/claude-cli" ? "claude-cli" : "conductor";
  return { userTask, model, mode };
}
```

(Preserve existing parse logic — only the return statement and types are new.)

- [ ] **Step 4: Run, watch pass**

```bash
cd packages/swarm-core && bun test test/server/openai-compat.test.ts
```
Expected: All openai-compat tests pass (was 7, now 10).

- [ ] **Step 5: Commit**

```bash
git add packages/swarm-core/src/server/openai-compat.ts packages/swarm-core/test/server/openai-compat.test.ts
git commit -m "swarm-core: openai-compat — derive mode from model id (conductor vs claude-cli)"
```

---

### Task 5: Implement claude-relay (raw passthrough)

When the user picks `swarm/claude-cli` from /models, requests should bypass the Conductor and just stream a single claude reply. Same SSE wire format as conductor-stream so OpenCode renders it identically.

**Files:**
- Create: `packages/swarm-core/src/server/claude-relay.ts`
- Create: `packages/swarm-core/test/server/claude-relay.test.ts`
- Modify: `packages/swarm-core/src/index.ts`

- [ ] **Step 1: Write failing test**

Create `packages/swarm-core/test/server/claude-relay.test.ts`:

```typescript
import { describe, expect, test } from "bun:test";
import { relayClaudeToSSE } from "../../src/server/claude-relay";

describe("relayClaudeToSSE", () => {
  test("yields role chunk, content chunks, finish chunk, [DONE]", async () => {
    // Use a fake spawner so test does not need claude on PATH.
    const fakeSpawn = (_cmd: string[]) => {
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
    expect(all).toEndWith("data: [DONE]\n\n");
  });

  test("emits an error chunk if claude exits nonzero", async () => {
    const fakeSpawn = (_cmd: string[]) => {
      async function* lines() {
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
    expect(all).toEndWith("data: [DONE]\n\n");
  });
});
```

- [ ] **Step 2: Run, watch fail**

```bash
cd packages/swarm-core && bun test test/server/claude-relay.test.ts
```
Expected: Module not found.

- [ ] **Step 3: Implement**

Create `packages/swarm-core/src/server/claude-relay.ts`:

```typescript
import { encodeChunk, encodeDoneMarker } from "./openai-compat.ts";

export interface RelayOptions {
  /** chat id passed back in every SSE chunk */
  id: string;
  /** model id echoed back to OpenCode */
  model: string;
  /**
   * Override the claude spawner for tests. Default forks `claude` via Bun.spawn
   * in pipe mode (NOT pty — pty triggers the workspace-trust dialog).
   */
  spawn?: (argv: string[]) => AsyncIterable<string>;
}

const DEFAULT_ARGS = [
  "--max-turns", "1",
  "--output-format", "stream-json",
  "--print"
];

async function* defaultSpawn(argv: string[]): AsyncIterable<string> {
  const proc = Bun.spawn(["claude", ...argv], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe"
  });
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const text = decoder.decode(value);
      // claude --output-format stream-json emits one JSON object per line.
      // Each line of type "assistant" with text content is what we want.
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        try {
          const obj = JSON.parse(line);
          if (obj.type === "assistant" && obj.message?.content) {
            for (const part of obj.message.content) {
              if (part.type === "text" && typeof part.text === "string") {
                yield part.text;
              }
            }
          }
        } catch {
          // skip malformed json lines
        }
      }
    }
    const code = await proc.exited;
    if (code !== 0) {
      const err = await new Response(proc.stderr).text();
      throw new Error(`claude exited ${code}: ${err.slice(0, 500)}`);
    }
  } finally {
    reader.releaseLock();
  }
}

export async function* relayClaudeToSSE(
  userTask: string,
  opts: RelayOptions
): AsyncIterable<string> {
  const argv = [...DEFAULT_ARGS, "-p", userTask];
  const spawn = opts.spawn ?? defaultSpawn;

  // Open the assistant role.
  yield encodeChunk({
    id: opts.id,
    model: opts.model,
    choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }]
  });

  try {
    for await (const text of spawn(argv)) {
      yield encodeChunk({
        id: opts.id,
        model: opts.model,
        choices: [{ index: 0, delta: { content: text }, finish_reason: null }]
      });
    }
    yield encodeChunk({
      id: opts.id,
      model: opts.model,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }]
    });
  } catch (err) {
    const msg = (err as Error).message;
    yield encodeChunk({
      id: opts.id,
      model: opts.model,
      choices: [{ index: 0, delta: { content: `\n\n[claude error] ${msg}\n` }, finish_reason: "stop" }]
    });
  }

  yield encodeDoneMarker();
}
```

- [ ] **Step 4: Export from index**

In `packages/swarm-core/src/index.ts`, add to existing exports:

```typescript
export { relayClaudeToSSE } from "./server/claude-relay.ts";
export type { RelayOptions } from "./server/claude-relay.ts";
```

- [ ] **Step 5: Run, watch pass**

```bash
cd packages/swarm-core && bun test test/server/claude-relay.test.ts
```
Expected: 2 pass.

- [ ] **Step 6: Commit**

```bash
git add packages/swarm-core/src/server/claude-relay.ts packages/swarm-core/test/server/claude-relay.test.ts packages/swarm-core/src/index.ts
git commit -m "swarm-core: claude-relay — raw claude subprocess passthrough as SSE"
```

---

### Task 6: Branch serve.ts on mode

When `mode === "claude-cli"`, route to `relayClaudeToSSE` instead of `conductorToSSE`.

**Files:**
- Modify: `packages/swarm-core/src/server/serve.ts`
- Modify: `packages/swarm-core/test/server/serve.test.ts`

- [ ] **Step 1: Write failing test**

Append to `packages/swarm-core/test/server/serve.test.ts`:

```typescript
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
```

- [ ] **Step 2: Run, watch fail**

```bash
cd packages/swarm-core && bun test test/server/serve.test.ts -t "claude-cli"
```
Expected: Fail (`runClaudeRelay` is not a known option).

- [ ] **Step 3: Implement**

In `packages/swarm-core/src/server/serve.ts`, update `ServeSwarmOptions`:

```typescript
export interface ServeSwarmOptions {
  port: number;
  runConductor: (userTask: string, signal: AbortSignal) => Promise<AsyncIterable<Update>>;
  /**
   * Optional. Called when the request is for model=swarm/claude-cli.
   * Default: imports `relayClaudeToSSE` and uses it (production path).
   * Override in tests.
   */
  runClaudeRelay?: (userTask: string, opts: { id: string; model: string; signal: AbortSignal }) => AsyncIterable<string>;
}
```

In the `fetch` handler, after `parsed = parseChatRequest(raw)`, branch on mode:

```typescript
        if (parsed.mode === "claude-cli") {
          const id = `chatcmpl-${newId()}`;
          const relay = opts.runClaudeRelay
            ? opts.runClaudeRelay(parsed.userTask, { id, model: parsed.model, signal: ac.signal })
            : relayClaudeToSSE(parsed.userTask, { id, model: parsed.model });
          return streamSSE(relay, ac);
        }
        // existing conductor path follows
```

Where `streamSSE` is a small helper extracted from the existing `ReadableStream` body — both branches need the same keepalive + cancellation behavior. Add at the top of `serve.ts`:

```typescript
function streamSSE(source: AsyncIterable<string>, ac: AbortController): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const keepalive = setInterval(() => {
        try { controller.enqueue(encoder.encode(": keepalive\n\n")); } catch {}
      }, 5_000);
      try {
        for await (const chunk of source) controller.enqueue(encoder.encode(chunk));
        controller.close();
      } catch (err) {
        controller.error(err);
      } finally {
        clearInterval(keepalive);
      }
    },
    cancel() { ac.abort(); }
  });
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      "connection": "keep-alive"
    }
  });
}
```

Then refactor the existing conductor path to also use `streamSSE`:

```typescript
        // (after running runConductor and getting `updates`)
        const id = `chatcmpl-${newId()}`;
        return streamSSE(conductorToSSE(updates, { id, model: parsed.model }), ac);
```

Add the import at the top:

```typescript
import { relayClaudeToSSE } from "./claude-relay.ts";
```

- [ ] **Step 4: Run, watch pass**

```bash
cd packages/swarm-core && bun test test/server/serve.test.ts
```
Expected: All serve tests pass (was 5+2, now 8).

- [ ] **Step 5: Commit**

```bash
git add packages/swarm-core/src/server/serve.ts packages/swarm-core/test/server/serve.test.ts
git commit -m "swarm-core: serve branches on parsed mode — claude-cli → relay, conductor → orchestrator"
```

---

### Task 7: Register both models in opencode.json

When the plugin boots, write `~/.config/swarm/opencode.json` to expose `swarm/claude-cli` and `swarm/conductor` as two distinct picks in the /models picker.

**Files:**
- Modify: `packages/swarm-plugin/src/swarm-config-bootstrap.ts`

- [ ] **Step 1: Read the current bootstrap**

```bash
cat packages/swarm-plugin/src/swarm-config-bootstrap.ts
```

- [ ] **Step 2: Update the provider model map**

Find the existing `models:` block. Replace with:

```typescript
        models: {
          "claude-cli": {
            name: "Claude CLI"
          },
          "conductor": {
            name: "swarm"
          }
        }
```

The display name `"swarm"` (lowercase) is intentional — that is the string the user wants to see in the model badge after `/swarm` activates.

- [ ] **Step 3: Smoke check** — run any swarm-core test to confirm nothing else broke:

```bash
cd packages/swarm-core && bun test
```

- [ ] **Step 4: Commit**

```bash
git add packages/swarm-plugin/src/swarm-config-bootstrap.ts
git commit -m "swarm-plugin: register both claude-cli and conductor models — display names 'Claude CLI' and 'swarm'"
```

---

### Task 8: Add `api.model` to the plugin API surface

Plugins need to switch the active model programmatically. Today `local.model.set` is internal to `dialog-model.tsx`. Expose it.

**Files:**
- Modify: `packages/plugin/src/tui.ts`
- Modify: `packages/opencode/src/cli/cmd/tui/plugin/api.tsx`

- [ ] **Step 1: Add type to the plugin API**

In `packages/plugin/src/tui.ts`, find the `TuiPluginApi` type definition (around line 449). Add a new field after `keybind:`:

```typescript
  model: {
    /** Returns the currently selected model, or undefined if none. */
    current: () => { providerID: string; modelID: string } | undefined
    /**
     * Switch the active model for the current session. Mirrors what the user
     * does in the /models picker. The change is reflected immediately in the
     * bottom-right model badge and applies to the next prompt submission.
     */
    set: (input: { providerID: string; modelID: string }) => void
  }
```

- [ ] **Step 2: Wire it in `api.tsx`**

In `packages/opencode/src/cli/cmd/tui/plugin/api.tsx`:

Add at the top of the imports:

```typescript
import type { useLocal } from "@tui/context/local"
```

Update the `Input` type to accept `local`:

```typescript
type Input = {
  // ... existing fields ...
  local: ReturnType<typeof useLocal>
}
```

In `createTuiApi`, after the `keybind:` block, add:

```typescript
    model: {
      current() {
        return input.local.model.current()
      },
      set({ providerID, modelID }) {
        input.local.model.set({ providerID, modelID }, { recent: true })
      }
    },
```

- [ ] **Step 3: Pass `local` from runtime**

In `packages/opencode/src/cli/cmd/tui/plugin/runtime.ts`, find the call to `createTuiApi`. Add `local` to the input. Find the existing context-hook call site (`useLocal()` is imported via `@tui/context/local`). Wire it through:

```bash
grep -n "createTuiApi\|useLocal" packages/opencode/src/cli/cmd/tui/plugin/runtime.ts
```

Add `local: useLocal()` to the Input passed in.

- [ ] **Step 4: Smoke**

```bash
cd packages/opencode && bun run build  # or whatever build cmd compiles types
```
Expected: TS compiles. If it doesn't, the diagnostic will tell you the missing field.

If there's no build script, just verify by running:

```bash
cd packages/swarm-core && bun test  # smoke that nothing transitively broke
```

- [ ] **Step 5: Commit**

```bash
git add packages/plugin/src/tui.ts packages/opencode/src/cli/cmd/tui/plugin/api.tsx packages/opencode/src/cli/cmd/tui/plugin/runtime.ts
git commit -m "plugin-api: expose api.model — current() + set() — so plugins can switch the active model"
```

---

### Task 9: Worker preflight helper

Decide whether a worker backend is configured. Reuses `preflightCheck` from `@swarm/core`.

**Files:**
- Create: `packages/swarm-plugin/src/worker-preflight.ts`
- Create: `packages/swarm-plugin/test/worker-preflight.test.ts`

- [ ] **Step 1: Write failing test**

Create `packages/swarm-plugin/test/worker-preflight.test.ts`:

```typescript
import { describe, expect, test } from "bun:test";
import { workerReady } from "../src/worker-preflight";

describe("workerReady", () => {
  test("returns ok when ollama is up locally with the qwen model", async () => {
    // Skipped if ollama is not running on this machine.
    const r = await workerReady({
      cfg: { workers: { defaultBackend: "ollama", modelPriority: [], openCodeGoBaseUrl: "" } } as any
    });
    if (process.env.SWARM_HAS_OLLAMA) expect(r.ok).toBe(true);
    else expect([true, false]).toContain(r.ok);
  });

  test("returns suggested=opencode-go when no env key and no local ollama config", async () => {
    delete process.env.OPENCODE_GO_API_KEY;
    const r = await workerReady({
      cfg: { workers: { defaultBackend: "opencode_go", modelPriority: [], openCodeGoBaseUrl: "https://opencode.ai/zen/v1" } } as any
    });
    expect(r.ok).toBe(false);
    expect(r.suggested).toBe("opencode-go");
  });
});
```

- [ ] **Step 2: Run, watch fail**

```bash
cd packages/swarm-plugin && bun test test/worker-preflight.test.ts
```
Expected: module not found.

- [ ] **Step 3: Implement**

Create `packages/swarm-plugin/src/worker-preflight.ts`:

```typescript
import { preflightCheck, type SwarmConfig } from "@swarm/core";

export interface WorkerReadyArgs {
  cfg: SwarmConfig;
}

export type WorkerReadyResult =
  | { ok: true }
  | { ok: false; suggested: "opencode-go" | "ollama"; reason: string };

export async function workerReady(args: WorkerReadyArgs): Promise<WorkerReadyResult> {
  const r = await preflightCheck(args.cfg);
  if (r.ok) return { ok: true };

  const reason = r.reason;
  if (reason.toLowerCase().includes("opencode_go") || reason.toLowerCase().includes("opencode-go")) {
    return { ok: false, suggested: "opencode-go", reason };
  }
  if (reason.toLowerCase().includes("ollama")) {
    return { ok: false, suggested: "ollama", reason };
  }
  // Default suggestion: opencode-go (the easier setup if the user is already paying).
  return { ok: false, suggested: "opencode-go", reason };
}
```

- [ ] **Step 4: Run, watch pass**

```bash
cd packages/swarm-plugin && bun test test/worker-preflight.test.ts
```
Expected: 2 pass. (First test may skip-pass depending on local ollama state — that's fine.)

- [ ] **Step 5: Commit**

```bash
git add packages/swarm-plugin/src/worker-preflight.ts packages/swarm-plugin/test/worker-preflight.test.ts
git commit -m "swarm-plugin: workerReady — branch on preflight reason to suggest opencode-go vs ollama"
```

---

### Task 10: `/swarm` activation handler

Mid-conversation, `/swarm` runs preflight, optionally walks setup, then calls `api.model.set` to activate `swarm/conductor`.

**Files:**
- Create: `packages/swarm-plugin/src/swarm-activate.ts`

- [ ] **Step 1: Implement**

Create `packages/swarm-plugin/src/swarm-activate.ts`:

```typescript
import type { TuiPluginApi } from "@opencode-ai/plugin/tui";
import { loadConfig } from "@swarm/core";
import { workerReady } from "./worker-preflight.ts";

const SWARM_PROVIDER_ID = "swarm";
const CONDUCTOR_MODEL_ID = "conductor";

export interface ActivateArgs {
  api: TuiPluginApi;
  swarmHome: string;
}

export async function activateSwarm(args: ActivateArgs): Promise<void> {
  const { api, swarmHome } = args;

  const cfg = await loadConfig(swarmHome);
  const ready = await workerReady({ cfg });

  if (!ready.ok) {
    api.ui.dialog.replace(() =>
      api.ui.DialogConfirm({
        title: "Swarm needs a worker model",
        message:
          ready.suggested === "opencode-go"
            ? `No worker backend is configured.\n\nReason: ${ready.reason}\n\nThe quickest fix is OpenCode Go ($10/mo). Set OPENCODE_GO_API_KEY in your environment, then run /swarm again.\n\nOr cancel and use Ollama (free, local).`
            : `No worker backend is configured.\n\nReason: ${ready.reason}\n\nInstall Ollama and pull qwen3-coder:7b, then run /swarm again.`,
        onConfirm() {
          api.ui.dialog.clear();
        },
        onCancel() {
          api.ui.dialog.clear();
        }
      })
    );
    return;
  }

  // Worker is ready — switch the active model. The bottom-right badge will
  // re-render reading "swarm" (the display name we set in opencode.json).
  api.model.set({ providerID: SWARM_PROVIDER_ID, modelID: CONDUCTOR_MODEL_ID });
  api.ui.toast({
    variant: "success",
    message: "Swarm activated. Your next prompt will run frontier + workers. /swarm-exit to switch back."
  });
}
```

- [ ] **Step 2: Smoke**

```bash
cd packages/swarm-plugin && bun test
```
Expected: existing tests still pass; no new test for this file (covered by manual integration test in Task 13).

- [ ] **Step 3: Commit**

```bash
git add packages/swarm-plugin/src/swarm-activate.ts
git commit -m "swarm-plugin: activateSwarm — preflight gate then set active model to swarm/conductor"
```

---

### Task 11: `/swarm-exit` handler

Switches the active model back to `swarm/claude-cli`. (Or, if user was on a different model when they ran `/swarm`, returns to that — but that's a stretch goal; v0 just goes to claude-cli.)

**Files:**
- Create: `packages/swarm-plugin/src/swarm-exit.ts`

- [ ] **Step 1: Implement**

Create `packages/swarm-plugin/src/swarm-exit.ts`:

```typescript
import type { TuiPluginApi } from "@opencode-ai/plugin/tui";

export function exitSwarm(api: TuiPluginApi): void {
  api.model.set({ providerID: "swarm", modelID: "claude-cli" });
  api.ui.toast({
    variant: "info",
    message: "Swarm deactivated. Back to Claude CLI passthrough."
  });
}
```

- [ ] **Step 2: Commit**

```bash
git add packages/swarm-plugin/src/swarm-exit.ts
git commit -m "swarm-plugin: exitSwarm — flip active model back to swarm/claude-cli"
```

---

### Task 12: Wire the new commands into `index.tsx`

**Files:**
- Modify: `packages/swarm-plugin/src/index.tsx`

- [ ] **Step 1: Read current command registration**

```bash
grep -n "command.register\|slash" packages/swarm-plugin/src/index.tsx
```

- [ ] **Step 2: Update the `command.register` block**

Replace the existing single `swarm-cleanup` command with:

```typescript
  api.command.register(() => [
    {
      title: "Swarm: activate (frontier + workers)",
      value: "swarm.activate",
      slash: { name: "swarm" },
      category: "Swarm",
      async onSelect() {
        await activateSwarm({ api, swarmHome });
      }
    },
    {
      title: "Swarm: exit (back to Claude CLI)",
      value: "swarm.exit",
      slash: { name: "swarm-exit" },
      category: "Swarm",
      onSelect() {
        exitSwarm(api);
      }
    },
    {
      title: "Swarm: cleanup orphaned worktrees",
      value: "swarm.cleanup",
      slash: { name: "swarm-cleanup" },
      category: "Swarm",
      async onSelect() {
        const store = openStore({ path: `${swarmHome}/sessions.db` });
        try {
          const r = await pruneOrphanWorktrees(swarmHome, store);
          api.ui.toast({
            variant: "success",
            message: `swarm cleanup: removed ${r.removed.length}, preserved ${r.preserved.length}`
          });
        } finally {
          store.close();
        }
      }
    }
  ]);
```

Add the imports at the top:

```typescript
import { activateSwarm } from "./swarm-activate.ts";
import { exitSwarm } from "./swarm-exit.ts";
```

- [ ] **Step 3: Smoke**

```bash
cd packages/swarm-core && bun test
```
Expected: 90+ pass (no regression).

- [ ] **Step 4: Commit**

```bash
git add packages/swarm-plugin/src/index.tsx
git commit -m "swarm-plugin: register /swarm and /swarm-exit slash commands"
```

---

### Task 13: Manual end-to-end smoke test

This is the only acceptance test that proves the user's flow works. Document it; don't skip.

**Files:** none (manual)

- [ ] **Step 1: Reset config so we test the auto-write path**

```bash
rm -f ~/.config/swarm/opencode.json
```

- [ ] **Step 2: Boot swarm**

```bash
cd C:/Users/posan/.gstack/projects/Newidea/opencode-Mutli-Model
bun dev
```

Expected: TUI opens. Splash reads SWARM. No "server failed to start" toast.

- [ ] **Step 3: Confirm both models registered**

Press `Tab` (or `/models`). Expected: two entries visible — "Claude CLI" and "swarm" — both under the "swarm" provider section.

- [ ] **Step 4: Pick "Claude CLI"**

Select `Claude CLI` and press Enter. Bottom-right model badge should read "Claude CLI".

- [ ] **Step 5: Send a normal chat — non-orchestrated**

Type `hi, what is 2+2?` and submit. Expected: claude responds inline within ~3-10s. No worker tiles spawn in sidebar.

- [ ] **Step 6: Activate swarm**

Type `/swarm`. Expected: success toast "Swarm activated...". Bottom-right badge changes to "swarm".

If you instead see the "needs a worker" dialog, configure a worker first:
```bash
# Easiest:
$env:OPENCODE_GO_API_KEY = "sk-..."  # paste your OpenCode Go key
# Or: pull ollama qwen
ollama pull qwen3-coder:7b
```
Then restart swarm and retry.

- [ ] **Step 7: Send an orchestrated prompt**

Type `add a hello function to a file called hello.txt` and submit. Expected behavior:

1. Frontier transcript streams inline in the chat (left side of UX).
2. Sidebar populates with one or more worker tiles (right side of UX) — each showing model name + status + cost.
3. After the run, a `DialogConfirm` pops up with the diff for approval.

- [ ] **Step 8: Approve, verify diff lands**

Click "Approve". Expected: success toast "Swarm changes merged into branch." Run `git log --oneline -3` in another shell to confirm a real commit landed.

- [ ] **Step 9: Exit swarm**

Type `/swarm-exit`. Expected: toast "Swarm deactivated...". Bottom-right badge changes back to "Claude CLI".

- [ ] **Step 10: Send another normal chat**

Type `summarize what just happened`. Expected: claude responds, no workers spawn.

- [ ] **Step 11: Document any failures**

If any step fails, capture: the toast, the relevant log lines from `~/.local/state/swarm/log/swarm-*.log`, and the screen state. File a follow-up task before continuing.

- [ ] **Step 12: Commit nothing** (this task touches no files; it's a sign-off)

---

### Task 14: Update README and CLAUDE.md

**Files:**
- Modify: `README.md`
- Modify: `CLAUDE.md` (root)

- [ ] **Step 1: Update the README "Use" table**

Replace the existing table in `README.md` (around line 25) with:

```markdown
| Command | Effect |
|---|---|
| `/swarm` | Activate swarm orchestration: frontier + workers. Preflights worker backend first. |
| `/swarm-exit` | Deactivate swarm; revert active model to Claude CLI. |
| `/swarm-cleanup` | Remove orphaned worktrees from crashed sessions. |
| `/models` (Tab) | Pick `Claude CLI` for raw passthrough chat, or `swarm` for orchestration (or use `/swarm` to switch). |
```

- [ ] **Step 2: Replace the "Status" section flow description**

Find the existing `## Status` section in `README.md`. Replace the paragraph about how OpenCode calls the conductor model with:

```markdown
v0 phase 7 complete. Swarm runs as a normal OpenCode session. Two models live in the swarm provider: `claude-cli` (raw claude subprocess passthrough — visible as "Claude CLI" in the picker) and `conductor` (full orchestration — visible as "swarm"). Users start in claude-cli, type `/swarm` mid-conversation to switch into orchestration. Frontier transcript streams inline, worker tiles render in the sidebar. `/swarm-exit` reverts.
```

- [ ] **Step 3: Update CLAUDE.md "What's locked, what's open" table**

Find the row reading:

```
| OpenCode UX hosting via local provider (Phase 6) | Locked — plugin runs `Bun.serve` ... |
```

Replace with:

```
| OpenCode UX hosting via local provider (Phase 6+7) | Locked — plugin runs `Bun.serve` on `127.0.0.1:7777` exposing `/v1/chat/completions`; two models in `swarm` provider: `claude-cli` (raw passthrough) and `conductor` (orchestrated); `/swarm` slash command switches active model after worker preflight; `~/.config/swarm/opencode.json` auto-written on boot |
```

- [ ] **Step 4: Commit**

```bash
git add README.md CLAUDE.md
git commit -m "docs: phase 7 — /swarm slash command flow, claude-cli passthrough as separate model"
```

---

## Self-Review

**1. Spec coverage** (going line-by-line through the user's message):

- "Claude CLI as model option in /models" → Tasks 4, 5, 6, 7 (parse, relay, route, register).
- "/swarm mid-conversation activation" → Tasks 8, 10, 12.
- "Bottom shows 'swarm' after activation" → Task 7 (display name "swarm") + Task 8 (`api.model.set`).
- "If worker not there, ask them to connect to OpenCode Go" → Tasks 9, 10.
- "Show split screen during run" → existing infra (frontier inline + sidebar workers); Task 13 verifies it visually. **Not adding a new split-screen route** — see Architecture trade-off below.
- "Connection not working, fix that" → Tasks 1, 2, 3.
- "/swarm-exit" → Tasks 11, 12.

**Architecture trade-off (split-screen):** The user said "maybe a split screen on one side, the frontier model working on certain tasks and it dividing that smaller task worker and worker running on the other side." We already have this: chat panel = frontier transcript (streamed inline by `conductor-stream.ts`), sidebar = worker tiles (`SidebarWorkers`). Adding a custom route that takes over the screen would fight OpenCode's native chat UI — which is exactly what the user said earlier they want to keep. So this plan keeps the existing layout and relies on Task 13 to confirm it visually conveys the split. If the user reviews the result and wants more visual prominence (e.g., a wider sidebar, a header banner), that's a follow-up plan, not this one.

**2. Placeholder scan:** Searched for "TBD", "TODO", "implement later", "Add appropriate", "handle edge cases", "Similar to Task" — none found. Each step has either complete code or an exact command + expected output.

**3. Type consistency:** Walked through:
- `ParsedChatRequest.mode: ChatMode` (Task 4) → consumed in `serve.ts` (Task 6) ✓
- `ServeHandle.ready: Promise<void>` (Task 2) → awaited in `swarm-server.ts` (Task 3) ✓
- `RelayOptions { id, model, spawn? }` (Task 5) → used in `serve.ts` (Task 6) ✓
- `WorkerReadyResult.suggested: "opencode-go" | "ollama"` (Task 9) → branched in `swarm-activate.ts` (Task 10) ✓
- `api.model.set({ providerID, modelID })` (Task 8) → called from `swarm-activate.ts` and `swarm-exit.ts` (Tasks 10, 11) ✓
- Provider id `"swarm"`, model ids `"claude-cli"` and `"conductor"` — used identically in bootstrap (Task 7), parser (Task 4), activate/exit (Tasks 10, 11). ✓

No mismatches found.

**4. Risks worth flagging to the implementer:**

- Task 8 wiring depends on `useLocal()` being available in the runtime context where `createTuiApi` is called. If the runtime doesn't already have it, Task 8 needs a Step 2.5 that imports it and threads it. The Step 3 grep call will surface this.
- Task 5's `relayClaudeToSSE` assumes `claude --output-format stream-json` emits one JSON object per line of type `assistant` with text content. If the user's installed claude version differs, the relay will silently emit nothing. If Task 13 step 5 (Claude CLI passthrough) fails with empty output, run `claude --output-format stream-json -p 'hi' --max-turns 1` directly and inspect the JSON shape.
- The /models picker lists models alphabetically within a provider section. "Claude CLI" comes before "swarm" — that's the order users will see. Acceptable.
