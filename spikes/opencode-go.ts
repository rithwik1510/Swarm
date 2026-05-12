/**
 * Spike #4 — OpenCode Go raw API verification
 *
 * Verifies the OpenCode Go HTTP schema, base URL, auth header form, and the
 * REAL identifiers of the OSS models we plan to route Workers to. Captures
 * the live `/models` listing and per-model health-check responses into
 * fixtures/ so subsequent v0 work can pin against actual values rather than
 * marketing-copy guesses.
 *
 * Run from fork root: `OPENCODE_GO_API_KEY=xxx bun run --cwd spikes spike:opencode-go`
 */
import { writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { log } from "./_shared/log.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

const KEY = process.env.OPENCODE_GO_API_KEY;
if (!KEY) {
  console.error("OPENCODE_GO_API_KEY is required. Set it and re-run.");
  process.exit(1);
}

// Candidate base URLs to try (search results were ambiguous; spike pins one).
// Order matters: first 200 wins.
const CANDIDATE_BASES = [
  "https://opencode.ai/zen/v1",
  "https://opencode.ai/go/v1",
  "https://api.opencode.ai/v1",
  "https://opencode.ai/api/v1"
];

// Candidate model names from search-results / marketing copy. Spike checks
// each against the live API and the finding doc updates the canonical list.
const CANDIDATE_MODELS = [
  "minimax-m2.7-free",
  "kimi-k2.5",
  "glm-5",
  "big-pickle",
  "qwen2.5-coder-32b",
  "deepseek-v3.2"
];

interface BaseProbe {
  base: string;
  modelsEndpoint: number;
  modelsBody: unknown;
  ok: boolean;
}

interface ModelCallResult {
  model: string;
  status: number;
  durationMs: number;
  ok: boolean;
  responseShape: string[];
  body: unknown;
  error?: string;
}

async function probeBase(base: string): Promise<BaseProbe> {
  try {
    const r = await fetch(`${base}/models`, {
      headers: { Authorization: `Bearer ${KEY}` }
    });
    const body = r.headers.get("content-type")?.includes("application/json")
      ? await r.json()
      : await r.text();
    return {
      base,
      modelsEndpoint: r.status,
      modelsBody: body,
      ok: r.ok
    };
  } catch (err) {
    return {
      base,
      modelsEndpoint: 0,
      modelsBody: { error: (err as Error).message },
      ok: false
    };
  }
}

async function tryOne(base: string, model: string): Promise<ModelCallResult> {
  const start = Date.now();
  try {
    const r = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: "Reply with the single word OK." },
          { role: "user", content: "Health check." }
        ],
        max_tokens: 10
      })
    });
    const body = r.headers.get("content-type")?.includes("application/json")
      ? await r.json()
      : await r.text();
    const responseShape =
      typeof body === "object" && body !== null
        ? Object.keys(body as Record<string, unknown>)
        : [];
    return {
      model,
      status: r.status,
      durationMs: Date.now() - start,
      ok: r.ok,
      responseShape,
      body
    };
  } catch (err) {
    return {
      model,
      status: 0,
      durationMs: Date.now() - start,
      ok: false,
      responseShape: [],
      body: null,
      error: (err as Error).message
    };
  }
}

log.info("probing candidate base URLs...");
const probes: BaseProbe[] = [];
for (const b of CANDIDATE_BASES) {
  const p = await probeBase(b);
  log.info({ base: b, status: p.modelsEndpoint, ok: p.ok }, "probe");
  probes.push(p);
  if (p.ok) break;
}
const winner = probes.find((p) => p.ok);

if (!winner) {
  log.error("no candidate base URL responded with 2xx — auth may be wrong, or all URLs are stale");
  writeFileSync(join(HERE, "fixtures/opencode-go-responses.json"), JSON.stringify({ probes, results: [] }, null, 2));
  console.log("\n=== summary ===");
  console.log("BASE_URL: none of the candidates worked");
  console.log("probes:", JSON.stringify(probes, null, 2));
  process.exit(2);
}

log.info({ base: winner.base }, "winner");

const results: ModelCallResult[] = [];
for (const m of CANDIDATE_MODELS) {
  const r = await tryOne(winner.base, m);
  log.info({ model: m, status: r.status, ok: r.ok, ms: r.durationMs }, "model result");
  results.push(r);
}

const summary = { probes, winnerBase: winner.base, modelsListing: winner.modelsBody, results };
writeFileSync(join(HERE, "fixtures/opencode-go-responses.json"), JSON.stringify(summary, null, 2));

console.log("\n=== summary ===");
console.log("BASE_URL:", winner.base);
console.log("Models listing keys:", typeof winner.modelsBody === "object" && winner.modelsBody !== null
  ? Object.keys(winner.modelsBody as Record<string, unknown>)
  : "(non-object)");
console.log("\nModel calls:");
for (const r of results) {
  console.log(`  ${r.model.padEnd(28)} ${r.ok ? "OK  " : "FAIL"} ${String(r.status).padStart(3)}  ${r.durationMs}ms`);
}
console.log("\nFixture: spikes/fixtures/opencode-go-responses.json");
console.log("Now write findings/04-opencode-go.md with the pinned BASE_URL and the real model_priority list.");
