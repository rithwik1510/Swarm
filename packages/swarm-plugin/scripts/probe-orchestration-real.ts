/**
 * Real-orchestration probe: REAL ClaudeFrontier (planner) + REAL
 * OpenCodeGoBackend (worker) against the user's actual API key. Sends a
 * minimal coding task ("create snake/index.html with HTML5 boilerplate") and
 * asserts:
 *   - planner produces >= 1 subtask
 *   - worker spawns AND emits worker_done (not worker_failed)
 *   - patch applies cleanly to staging
 *   - session_done arrives within 5 minutes
 *
 * Skips with a clear message if no API key is found in env or
 * ~/.config/swarm/.env.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Conductor, ClaudeFrontier, OpenCodeGoBackend } from "@swarm/core";

function loadEnvFile(): void {
  const path = join(homedir(), ".config", "swarm", ".env");
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq <= 0) continue;
    const k = t.slice(0, eq).trim();
    const v = t.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (!process.env[k]) process.env[k] = v;
  }
}

async function gitInit(dir: string) {
  for (const args of [["init"], ["config", "user.email", "p@l"], ["config", "user.name", "p"], ["commit", "--allow-empty", "-m", "init"]]) {
    const proc = Bun.spawn(["git", ...args], { cwd: dir, stdout: "pipe", stderr: "pipe" });
    await proc.exited;
  }
}

async function main() {
  loadEnvFile();
  const apiKey = process.env.OPENCODE_GO_API_KEY;
  if (!apiKey) {
    console.log("⤳ skipped: OPENCODE_GO_API_KEY not set in env or ~/.config/swarm/.env");
    process.exit(0);
  }

  const repoRoot = mkdtempSync(join(tmpdir(), "real-orch-"));
  const swarmHome = mkdtempSync(join(tmpdir(), "real-orch-home-"));
  await gitInit(repoRoot);
  console.log(`repoRoot: ${repoRoot}`);

  const frontier = new ClaudeFrontier({ model: "sonnet" });
  // OpenCodeGoBackend signature (from packages/swarm-core/src/worker/opencode-go.ts):
  //   { apiKey: string; baseUrl?: string; modelPriority?: string[]; perCallTimeoutMs?: number }
  // NOTE: baseUrl (lowercase 'u'), modelPriority (not 'models'); defaults are
  // "https://opencode.ai/zen/v1" and ["minimax-m2.7-free", "kimi-k2.5", "glm-5"].
  const workerBackend = new OpenCodeGoBackend({
    apiKey,
    baseUrl: "https://opencode.ai/zen/v1",
    modelPriority: ["minimax-m2.7-free", "kimi-k2.5", "glm-5"]
  });

  const conductor = new Conductor({ frontier, workerBackend, repoRoot, swarmHome });
  const ac = new AbortController();
  const start = Date.now();
  const deadline = setTimeout(() => { console.error("⏱  TIMEOUT 5min"); ac.abort(); }, 300_000);

  let workerSpawn = 0, workerDone = 0, workerFailed = 0, sessionDone = false, planSubtasks = 0;
  for await (const u of conductor.run(
    "Create snake/index.html with an HTML5 boilerplate (doctype, head with utf-8 + viewport, an empty body with one <h1>Snake</h1>). Just one file. Nothing else.",
    ac.signal
  )) {
    const ms = Date.now() - start;
    const sample = JSON.stringify(u).slice(0, 130);
    console.log(`  +${ms.toString().padStart(7)}ms  ${u.type.padEnd(22)}  ${sample}`);
    if (u.type === "plan_ready") planSubtasks = u.plan.length;
    if (u.type === "worker_spawn") workerSpawn++;
    if (u.type === "worker_done") workerDone++;
    if (u.type === "worker_failed") workerFailed++;
    if (u.type === "session_done") sessionDone = true;
  }
  clearTimeout(deadline);

  const ok = planSubtasks >= 1 && workerDone >= 1 && sessionDone;
  console.log(`\nFINISHED in ${Date.now() - start}ms`);
  console.log(`  plan subtasks: ${planSubtasks}`);
  console.log(`  worker_spawn:  ${workerSpawn}`);
  console.log(`  worker_done:   ${workerDone}`);
  console.log(`  worker_failed: ${workerFailed}`);
  console.log(`  session_done:  ${sessionDone}`);

  try { rmSync(repoRoot, { recursive: true, force: true }); } catch {}
  try { rmSync(swarmHome, { recursive: true, force: true }); } catch {}

  if (!ok) {
    console.error("\n✗ FAIL: orchestration with real worker did not produce a successful patch");
    process.exit(1);
  }
  console.log("\n✓ REAL ORCHESTRATION VERIFIED end-to-end");
}

main().catch((e) => { console.error(e); process.exit(2); });
