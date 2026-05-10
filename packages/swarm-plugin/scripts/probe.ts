/**
 * End-to-end probe of the swarm pipeline. Run with:
 *   bun run packages/swarm-plugin/scripts/probe.ts
 *
 * No mocks. Real subprocesses, real network. Used to verify the actual
 * behavior matches what the unit tests claim.
 */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

type Result = { name: string; ok: boolean; ms: number; detail: string };
const results: Result[] = [];

function header(s: string) {
  console.log(`\n========== ${s} ==========`);
}

async function probe(name: string, fn: () => Promise<{ ok: boolean; detail: string }>): Promise<void> {
  const start = Date.now();
  console.log(`\n[probe] ${name} ...`);
  try {
    const r = await fn();
    const ms = Date.now() - start;
    results.push({ name, ok: r.ok, ms, detail: r.detail });
    console.log(`  → ${r.ok ? "OK" : "FAIL"} (${ms}ms): ${r.detail}`);
  } catch (e) {
    const ms = Date.now() - start;
    results.push({ name, ok: false, ms, detail: `EXCEPTION: ${(e as Error).message}` });
    console.log(`  → EXCEPTION (${ms}ms): ${(e as Error).message}`);
  }
}

// ---- Probe 1: claude CLI is installed and works ----
async function probeClaudeVersion() {
  const proc = Bun.spawn(["claude", "--version"], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const code = await proc.exited;
  const out = (await new Response(proc.stdout).text()).trim();
  const err = (await new Response(proc.stderr).text()).trim();
  if (code !== 0) return { ok: false, detail: `exit ${code}, stderr: ${err.slice(0, 200)}` };
  return { ok: true, detail: out };
}

// ---- Probe 2: claude CLI responds to "hi" with stream-json ----
async function probeClaudeStream() {
  const proc = Bun.spawn(
    ["claude", "--model", "sonnet", "--max-turns", "1", "--output-format", "stream-json", "--print", "--verbose", "-p", "hi"],
    { stdin: "ignore", stdout: "pipe", stderr: "pipe" }
  );
  const timer = setTimeout(() => { try { proc.kill(); } catch {} }, 60_000);
  const out = await new Response(proc.stdout).text();
  const err = await new Response(proc.stderr).text();
  const code = await proc.exited;
  clearTimeout(timer);
  if (code !== 0) {
    return { ok: false, detail: `exit ${code}\nstderr: ${err.slice(0, 300)}\nstdout: ${out.slice(0, 300)}` };
  }
  // Look for at least one assistant text fragment
  let foundText = false;
  let assistantText = "";
  for (const line of out.split("\n")) {
    if (!line.trim()) continue;
    try {
      const obj = JSON.parse(line);
      if (obj.type === "assistant" && obj.message?.content) {
        for (const part of obj.message.content) {
          if (part.type === "text" && typeof part.text === "string") {
            foundText = true;
            assistantText += part.text;
          }
        }
      }
    } catch { /* skip non-json */ }
  }
  if (!foundText) {
    return { ok: false, detail: `no assistant text found. raw stdout (500 chars): ${out.slice(0, 500)}` };
  }
  return { ok: true, detail: `text: "${assistantText.slice(0, 100).replace(/\n/g, " ")}"` };
}

// ---- Probe 3: spawnClaudeText (our parser) returns text fragments ----
async function probeSpawnClaudeText() {
  const { spawnClaudeText } = await import("../../swarm-core/src/server/claude-relay.ts");
  const fragments: string[] = [];
  const start = Date.now();
  let timeToFirst = -1;
  for await (const text of spawnClaudeText(
    [
      "--model", "sonnet",
      "--max-turns", "1",
      "--output-format", "stream-json",
      "--print",
      "--verbose",
      "-p", "hi"
    ],
    { timeoutMs: 60_000 }
  )) {
    if (timeToFirst < 0) timeToFirst = Date.now() - start;
    fragments.push(text);
  }
  if (fragments.length === 0) return { ok: false, detail: "yielded zero fragments" };
  return { ok: true, detail: `${fragments.length} fragments, first @${timeToFirst}ms, total: "${fragments.join("").slice(0, 80).replace(/\n/g, " ")}"` };
}

// ---- Probe 4: server is listening on 7777 ----
async function probeServerListening() {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 1_000);
    const res = await fetch("http://127.0.0.1:7777/v1/models", { signal: ctrl.signal });
    clearTimeout(t);
    if (!res.ok) return { ok: false, detail: `status ${res.status}` };
    const body = await res.text();
    return { ok: true, detail: `models response: ${body.slice(0, 200)}` };
  } catch (e) {
    return { ok: false, detail: `not listening or unreachable: ${(e as Error).message}` };
  }
}

// ---- Probe 5: /v1/chat/completions with conductor model + "hi" ----
async function probeChatCompletions() {
  const start = Date.now();
  let timeToFirst = -1;
  let firstChunk = "";
  let allChunks = "";
  let hadDone = false;
  let chunkCount = 0;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 90_000);
    const res = await fetch("http://127.0.0.1:7777/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "swarm/conductor",
        stream: true,
        messages: [{ role: "user", content: "hi" }]
      }),
      signal: ctrl.signal
    });
    if (!res.ok || !res.body) {
      clearTimeout(t);
      return { ok: false, detail: `status ${res.status}` };
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value);
      if (timeToFirst < 0) {
        timeToFirst = Date.now() - start;
        firstChunk = chunk.slice(0, 200);
      }
      allChunks += chunk;
      chunkCount++;
      if (chunk.includes("data: [DONE]")) hadDone = true;
    }
    clearTimeout(t);
  } catch (e) {
    return { ok: false, detail: `error after ${Date.now() - start}ms, ${chunkCount} chunks: ${(e as Error).message}\nfirst chunk: ${firstChunk}` };
  }
  const totalMs = Date.now() - start;
  const haveContent = allChunks.includes('"content":');
  const havePlan = allChunks.includes("Plan:");
  return {
    ok: hadDone && haveContent,
    detail: `${chunkCount} chunks, ${totalMs}ms total, first @${timeToFirst}ms, [DONE]=${hadDone}, has-content=${haveContent}, has-plan=${havePlan}\nlast 300 chars: ${allChunks.slice(-300).replace(/\n/g, "\\n")}`
  };
}

// ---- Probe 6: env state ----
async function probeEnvState() {
  const envFile = join(homedir(), ".config", "swarm", ".env");
  const haveFile = existsSync(envFile);
  const fileContent = haveFile ? readFileSync(envFile, "utf8").replace(/=.*/g, "=<redacted>") : "(no .env)";
  const haveKeyInProcess = !!process.env.OPENCODE_GO_API_KEY;
  return {
    ok: true,
    detail: `.env exists: ${haveFile}\n${fileContent}\nprocess.env.OPENCODE_GO_API_KEY set: ${haveKeyInProcess}`
  };
}

// ---- Probe 7: swarm config ----
async function probeSwarmConfig() {
  // Mirror the loadConfig path
  const candidates = [
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "swarm", "swarm") : null,
    join(homedir(), ".local", "state", "swarm", "swarm"),
    join(homedir(), ".local", "state", "swarm")
  ].filter((x): x is string => !!x);
  for (const dir of candidates) {
    const path = join(dir, "config.json");
    if (existsSync(path)) {
      const content = readFileSync(path, "utf8");
      return { ok: true, detail: `found at ${path}\n${content}` };
    }
  }
  return { ok: false, detail: `no config.json in ${candidates.join(" / ")}` };
}

// ---- Run all probes ----
async function main() {
  header("ENV STATE");
  await probe("env-state", probeEnvState);
  await probe("swarm-config", probeSwarmConfig);

  header("CLAUDE CLI");
  await probe("claude --version", probeClaudeVersion);
  await probe("claude stream-json hi (raw)", probeClaudeStream);
  await probe("spawnClaudeText hi (our parser)", probeSpawnClaudeText);

  header("SWARM HTTP SERVER");
  await probe("GET /v1/models", probeServerListening);
  await probe("POST /v1/chat/completions hi (full flow)", probeChatCompletions);

  header("SUMMARY");
  let pass = 0, fail = 0;
  for (const r of results) {
    console.log(`  ${r.ok ? "PASS" : "FAIL"} ${r.name.padEnd(40)} ${r.ms.toString().padStart(6)}ms`);
    if (r.ok) pass++; else fail++;
  }
  console.log(`\n  ${pass} pass, ${fail} fail`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("PROBE SCRIPT CRASHED:", e);
  process.exit(2);
});
