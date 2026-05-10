import { newId } from "../ipc/id.ts";
import type { Update } from "../ipc/types.ts";
import { parseChatRequest } from "./openai-compat.ts";
import { conductorToSSE } from "./conductor-stream.ts";
import { relayClaudeToSSE } from "./claude-relay.ts";

export interface ServeSwarmOptions {
  /** TCP port. 0 = OS picks a free port (the chosen port appears in `handle.port`). */
  port: number;
  /**
   * Caller-provided factory: receives the userTask (extracted from the OpenAI
   * request's last user message) plus an AbortSignal that fires on client
   * disconnect. Returns an AsyncIterable<Update> — typically a Conductor.run().
   */
  runConductor: (userTask: string, signal: AbortSignal) => Promise<AsyncIterable<Update>>;
  /**
   * Optional override for the claude-cli relay path. Receives the userTask and
   * relay options (id + model + abort signal) and returns an SSE-formatted
   * AsyncIterable<string>. Tests use this to avoid spawning a real claude
   * subprocess. Production leaves this undefined and falls back to
   * `relayClaudeToSSE`.
   */
  runClaudeRelay?: (
    userTask: string,
    opts: { id: string; model: string; signal: AbortSignal }
  ) => AsyncIterable<string>;
}

export interface ServeHandle {
  /** The actual port the server bound to. */
  readonly port: number;
  /**
   * Resolves once the server has bound to its port. Rejects synchronously-but-
   * surfaced-as-a-promise if Bun.serve throws on bind (e.g. EADDRINUSE).
   * Callers should `await handle.ready` before assuming the server is live.
   */
  readonly ready: Promise<void>;
  /** Stop the server. Idempotent. */
  stop: () => void;
}

const MODEL_ID = "swarm/conductor";

/**
 * Drain an AsyncIterable<string> into an SSE Response. Adds a 5s keepalive
 * comment so intermediate proxies and the client side stay attentive even
 * when the planner is taking 30-90s before its first chunk lands. Calls
 * `ac.abort()` on client cancel.
 */
function streamSSE(source: AsyncIterable<string>, ac: AbortController): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      // Keepalive: prevent idle proxies from killing the connection during the
      // long claude planner call. .unref() so the timer doesn't keep the Bun
      // process alive when the user Ctrl+C's the TUI — without this, a leaked
      // interval in a stalled stream prevents process exit.
      const keepalive = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(": keepalive\n\n"));
        } catch {
          // controller may be closed; ignore
        }
      }, 5_000);
      (keepalive as unknown as { unref?: () => void })?.unref?.();

      // Race the iterator against the abort signal so Esc (which fires
      // ac.abort() via cancel() below) terminates the stream IMMEDIATELY
      // even when the conductor is blocked waiting on a hung subprocess.
      // Without this, `for await (const chunk of source)` only checks abort
      // at chunk boundaries, so a stuck claude planner call stays open
      // until the subprocess eventually dies on its own.
      const iterator = source[Symbol.asyncIterator]();
      const abortPromise = new Promise<{ done: true; value: undefined }>((resolve) => {
        if (ac.signal.aborted) {
          resolve({ done: true, value: undefined });
          return;
        }
        ac.signal.addEventListener(
          "abort",
          () => resolve({ done: true, value: undefined }),
          { once: true }
        );
      });

      try {
        let aborted = false;
        while (true) {
          const next = await Promise.race([iterator.next(), abortPromise]);
          if (next.done) {
            // If the source itself completed naturally it has already emitted
            // its own finish + [DONE] markers. If we broke out via abort, the
            // source is mid-stream — emit a synthetic end-of-stream so
            // OpenCode's openai-compat client sees a clean turn and unblocks
            // the prompt input. Without this, an Esc mid-stream leaves the
            // chat stuck in "in flight" forever waiting for [DONE].
            if (ac.signal.aborted) aborted = true;
            break;
          }
          controller.enqueue(encoder.encode(next.value));
        }
        if (aborted) {
          try {
            controller.enqueue(encoder.encode(
              "data: " + JSON.stringify({
                id: "abort", object: "chat.completion.chunk", model: "swarm/conductor",
                choices: [{ index: 0, delta: {}, finish_reason: "stop" }]
              }) + "\n\n"
            ));
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          } catch { /* controller may be closed */ }
        }
        controller.close();
      } catch (err) {
        controller.error(err);
      } finally {
        clearInterval(keepalive);
        // Best-effort: tell the iterator we're done so it can release resources.
        try {
          await iterator.return?.();
        } catch {
          // ignore
        }
      }
    },
    cancel() {
      ac.abort();
    }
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

export function serveSwarm(opts: ServeSwarmOptions): ServeHandle {
  let server: ReturnType<typeof Bun.serve> | null = null;
  const ready = new Promise<void>((resolve, reject) => {
    try {
      server = Bun.serve({
    port: opts.port,
    hostname: "127.0.0.1",
    // Bun's default 10s idleTimeout would kill a Conductor mid-run during the
    // claude planner call (which routinely takes 30-90s). 255 is the max.
    // We also emit SSE keepalive comments below to keep intermediate proxies
    // and the client streaming layer happy even during long quiet windows.
    idleTimeout: 255,
    async fetch(req: Request): Promise<Response> {
      const url = new URL(req.url);

      if (url.pathname === "/v1/models" && req.method === "GET") {
        return Response.json({
          object: "list",
          data: [
            { id: MODEL_ID, object: "model", created: Math.floor(Date.now() / 1000), owned_by: "swarm" }
          ]
        });
      }

      if (url.pathname === "/v1/chat/completions") {
        if (req.method !== "POST") {
          return new Response("Method Not Allowed", { status: 405, headers: { allow: "POST" } });
        }

        let parsed;
        try {
          const raw = await req.text();
          parsed = parseChatRequest(raw);
        } catch (err) {
          return Response.json(
            { error: { message: (err as Error).message, type: "invalid_request_error" } },
            { status: 400 }
          );
        }

        const ac = new AbortController();
        // If the client disconnects mid-stream, abort our backend.
        req.signal.addEventListener("abort", () => ac.abort(), { once: true });

        if (parsed.mode === "claude-cli") {
          const id = `chatcmpl-${newId()}`;
          const relay = opts.runClaudeRelay
            ? opts.runClaudeRelay(parsed.userTask, { id, model: parsed.model, signal: ac.signal })
            : relayClaudeToSSE(parsed.userTask, { id, model: parsed.model });
          return streamSSE(relay, ac);
        }

        // conductor path
        let updates: AsyncIterable<Update>;
        try {
          updates = await opts.runConductor(parsed.userTask, ac.signal);
        } catch (err) {
          return Response.json(
            { error: { message: (err as Error).message, type: "server_error" } },
            { status: 500 }
          );
        }

        const id = `chatcmpl-${newId()}`;
        return streamSSE(conductorToSSE(updates, { id, model: parsed.model }), ac);
      }

      return new Response("Not Found", { status: 404 });
    }
      });
      resolve();
    } catch (err) {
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
