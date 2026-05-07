import { newId } from "../ipc/id.ts";
import type { Update } from "../ipc/types.ts";
import { parseChatRequest } from "./openai-compat.ts";
import { conductorToSSE } from "./conductor-stream.ts";

export interface ServeSwarmOptions {
  /** TCP port. 0 = OS picks a free port (the chosen port appears in `handle.port`). */
  port: number;
  /**
   * Caller-provided factory: receives the userTask (extracted from the OpenAI
   * request's last user message) plus an AbortSignal that fires on client
   * disconnect. Returns an AsyncIterable<Update> — typically a Conductor.run().
   */
  runConductor: (userTask: string, signal: AbortSignal) => Promise<AsyncIterable<Update>>;
}

export interface ServeHandle {
  /** The actual port the server bound to. */
  readonly port: number;
  /** Stop the server. Idempotent. */
  stop: () => void;
}

const MODEL_ID = "swarm/conductor";

export function serveSwarm(opts: ServeSwarmOptions): ServeHandle {
  const server = Bun.serve({
    port: opts.port,
    hostname: "127.0.0.1",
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
        // If the client disconnects mid-stream, abort our Conductor.
        req.signal.addEventListener("abort", () => ac.abort(), { once: true });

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
        const sseStream = conductorToSSE(updates, { id, model: parsed.model });
        const encoder = new TextEncoder();
        const body = new ReadableStream<Uint8Array>({
          async start(controller) {
            try {
              for await (const chunk of sseStream) {
                controller.enqueue(encoder.encode(chunk));
              }
              controller.close();
            } catch (err) {
              controller.error(err);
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

      return new Response("Not Found", { status: 404 });
    }
  });

  return {
    get port() {
      return server.port;
    },
    stop() {
      try {
        server.stop(true);
      } catch {
        // already stopped
      }
    }
  };
}
