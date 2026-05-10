/**
 * Probe the conductor → conductorToSSE → streamSSE pipeline end-to-end.
 * Captures every byte the HTTP response would send and checks for [DONE].
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Conductor, ClaudeFrontier, serveSwarm,
  type WorkerBackend, type ServeHandle
} from "@swarm/core";

async function gitInit(dir: string) {
  for (const args of [["init"], ["config", "user.email", "p@l"], ["config", "user.name", "p"], ["commit", "--allow-empty", "-m", "init"]]) {
    const proc = Bun.spawn(["git", ...args], { cwd: dir, stdout: "pipe", stderr: "pipe" });
    await proc.exited;
  }
}

async function main() {
  const repoRoot = mkdtempSync(join(tmpdir(), "sse-probe-"));
  const swarmHome = mkdtempSync(join(tmpdir(), "sse-home-"));
  await gitInit(repoRoot);

  const frontier = new ClaudeFrontier({ model: "sonnet" });
  const workerBackend: WorkerBackend = {
    name: "stub",
    async run() { throw new Error("worker should not run"); }
  } as WorkerBackend;

  let handle: ServeHandle | null = null;
  try {
    handle = serveSwarm({
      port: 0,
      runConductor: async (userTask, signal) => {
        const c = new Conductor({ frontier, workerBackend, repoRoot, swarmHome });
        return c.run(userTask, signal);
      }
    });
    await handle.ready;

    console.log(`server listening on 127.0.0.1:${handle.port}`);
    const start = Date.now();

    const res = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "swarm/conductor",
        stream: true,
        messages: [{ role: "user", content: "hi" }]
      })
    });
    console.log(`response status ${res.status}, headers: ${JSON.stringify([...res.headers])}`);

    if (!res.body) { console.error("no body"); process.exit(1); }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    let chunkCount = 0;
    let timeToFirst = -1;
    let timeToContent = -1;
    let timeToDone = -1;
    let assistantText = "";
    let finishSeen = false;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const ms = Date.now() - start;
      if (timeToFirst < 0) timeToFirst = ms;
      const text = decoder.decode(value);
      buf += text;
      chunkCount++;

      // Print each line, marking DATA / KEEPALIVE / DONE
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        if (line === "data: [DONE]") {
          timeToDone = ms;
          console.log(`  +${ms.toString().padStart(6)}ms  [DONE]`);
        } else if (line.startsWith("data: ")) {
          try {
            const obj = JSON.parse(line.slice(6));
            const delta = obj.choices?.[0]?.delta;
            const finishReason = obj.choices?.[0]?.finish_reason;
            if (finishReason === "stop") {
              finishSeen = true;
              console.log(`  +${ms.toString().padStart(6)}ms  finish_reason:stop`);
            } else if (delta?.role) {
              console.log(`  +${ms.toString().padStart(6)}ms  delta.role=${delta.role}`);
            } else if (delta?.content) {
              if (timeToContent < 0) timeToContent = ms;
              console.log(`  +${ms.toString().padStart(6)}ms  content: "${delta.content.slice(0, 80).replace(/\n/g, "\\n")}"`);
              assistantText += delta.content;
            }
          } catch (e) {
            console.log(`  +${ms.toString().padStart(6)}ms  <parse error> ${line.slice(0, 80)}`);
          }
        } else if (line.startsWith(": keepalive")) {
          // skip noise
        } else {
          console.log(`  +${ms.toString().padStart(6)}ms  RAW: ${line.slice(0, 120)}`);
        }
      }
    }

    const totalMs = Date.now() - start;
    console.log(`\nFINISHED in ${totalMs}ms`);
    console.log(`  totalChunks=${chunkCount} firstChunk=${timeToFirst}ms firstContent=${timeToContent}ms done=${timeToDone}ms`);
    console.log(`  finishSeen=${finishSeen} doneSeen=${timeToDone >= 0}`);
    console.log(`  assistant text: "${assistantText.slice(0, 160).replace(/\n/g, " ")}"`);

    if (!finishSeen) console.error("\n✗ MISSING finish_reason:stop");
    if (timeToDone < 0) console.error("✗ MISSING [DONE] marker");
    if (finishSeen && timeToDone >= 0) console.log("\n✓ SSE stream complete with finish + [DONE]");

    process.exit((finishSeen && timeToDone >= 0) ? 0 : 1);
  } finally {
    handle?.stop();
    try { rmSync(repoRoot, { recursive: true, force: true }); } catch {}
    try { rmSync(swarmHome, { recursive: true, force: true }); } catch {}
  }
}

main().catch((e) => { console.error(e); process.exit(2); });
