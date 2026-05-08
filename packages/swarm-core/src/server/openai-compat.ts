/**
 * OpenAI Chat Completions wire format helpers.
 *
 * Reference: https://platform.openai.com/docs/api-reference/chat/streaming
 *
 * SSE chunk shape:
 *   data: {"id":"chatcmpl-...","object":"chat.completion.chunk","created":...,
 *          "model":"...","choices":[{"index":0,"delta":{...},"finish_reason":null}]}\n\n
 *
 * Final marker:
 *   data: [DONE]\n\n
 */

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
}

/**
 * Routing mode derived from the request's model id. Selects which backend
 * handles the chat: the orchestrator (`conductor`) or a raw claude CLI
 * passthrough (`claude-cli`).
 */
export type ChatMode = "conductor" | "claude-cli";

export interface ChatRequest {
  /** The task we'll feed to Conductor.run() — the latest user message's content. */
  userTask: string;
  /** True if the client sent stream: true. v0 only supports streaming responses. */
  stream: boolean;
  /** Model identifier as sent by the client. We echo it back in chunks. */
  model: string;
  /** Routing mode derived from `model`. swarm/claude-cli → claude-cli, else conductor. */
  mode: ChatMode;
}

export interface ChatChunkChoice {
  index: number;
  delta: {
    role?: "assistant";
    content?: string;
  };
  finish_reason: "stop" | "length" | "content_filter" | null;
}

export interface ChatChunk {
  id: string;
  model: string;
  choices: ChatChunkChoice[];
}

/**
 * Serialize a ChatChunk into an SSE-formatted string ending with the required \n\n.
 * Adds the OpenAI-required `object: "chat.completion.chunk"` and `created` fields.
 */
export function encodeChunk(chunk: ChatChunk): string {
  const payload = {
    id: chunk.id,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model: chunk.model,
    choices: chunk.choices
  };
  return `data: ${JSON.stringify(payload)}\n\n`;
}

/**
 * The canonical end-of-stream marker for SSE. OpenAI's protocol requires the
 * server emit literally `data: [DONE]\n\n` to signal stream completion.
 */
export function encodeDoneMarker(): string {
  return "data: [DONE]\n\n";
}

/**
 * Parse an incoming chat-completions request body. Extracts the latest user
 * message content as the userTask we'll feed to Conductor. Throws if the
 * shape is unexpected — caller maps to a 400.
 */
export function parseChatRequest(rawBody: string): ChatRequest {
  let parsed: any;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new Error("invalid JSON in request body");
  }
  if (!parsed || typeof parsed !== "object") throw new Error("request body must be an object");
  const messages = parsed.messages;
  if (!Array.isArray(messages)) throw new Error("messages must be an array");
  // Latest user message wins. v0 ignores history; each prompt = a fresh swarm session.
  const userMessages = messages.filter((m: ChatMessage) => m && m.role === "user");
  if (userMessages.length === 0) throw new Error("no user message in messages array");
  const userTask = String(userMessages[userMessages.length - 1].content ?? "");
  if (userTask.trim().length === 0) throw new Error("user message content is empty");
  const model = typeof parsed.model === "string" ? parsed.model : "swarm/conductor";
  const mode: ChatMode = model === "swarm/claude-cli" ? "claude-cli" : "conductor";
  return {
    userTask,
    stream: parsed.stream === true,
    model,
    mode
  };
}
