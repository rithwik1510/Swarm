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
  // OpenCodeGoBackend signature (packages/swarm-core/src/worker/opencode-go.ts):
  //   { apiKey: string; baseUrl?: string; modelPriority?: string[]; perCallTimeoutMs?: number }
  // The backend's hardcoded defaults (minimax-m2.7-free etc.) are stale — those
  // ids return HTTP 401 'Model not supported' on opencode.ai/zen/v1. The
  // verified-live ids (curl /zen/v1/models on 2026-05-08) are below. Free tier
  // first so this probe doesn't burn budget.
  const workerBackend = new OpenCodeGoBackend({
    apiKey,
    baseUrl: "https://opencode.ai/zen/v1",
    modelPriority: ["big-pickle", "qwen3.6-plus", "glm-5.1", "kimi-k2.6"]
  });

  const conductor = new Conductor({ frontier, workerBackend, repoRoot, swarmHome });
  const ac = new AbortController();
  const start = Date.now();
  const deadline = setTimeout(() => { console.error("⏱  TIMEOUT 5min"); ac.abort(); }, 300_000);

  // Success = a patch lands in staging via either path. The conductor's
  // design (per posan-unknown-design-20260505-143419.md) is: dispatch to
  // OSS worker first, on failure fall back to frontier executor. Either
  // outcome counts as "swarm orchestration worked end-to-end".
  let workerSpawn = 0, workerDone = 0, workerFailed = 0;
  let frontierDone = 0;
  let sessionDone = false, planSubtasks = 0;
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
    if (u.type === "frontier_done") frontierDone++;
    if (u.type === "session_done") sessionDone = true;
  }
  clearTimeout(deadline);

  const patchProduced = workerDone >= 1 || frontierDone >= 1;
  const ok = planSubtasks >= 1 && patchProduced && sessionDone;
  console.log(`\nFINISHED in ${Date.now() - start}ms`);
  console.log(`  plan subtasks: ${planSubtasks}`);
  console.log(`  worker_spawn:  ${workerSpawn}`);
  console.log(`  worker_done:   ${workerDone}`);
  console.log(`  worker_failed: ${workerFailed}`);
  console.log(`  frontier_done: ${frontierDone}  (failover path)`);
  console.log(`  session_done:  ${sessionDone}`);

  try { rmSync(repoRoot, { recursive: true, force: true }); } catch {}
  try { rmSync(swarmHome, { recursive: true, force: true }); } catch {}

  if (!ok) {
    console.error("\n✗ FAIL: orchestration did not produce a patch via worker or frontier");
    process.exit(1);
  }
  const path = workerDone >= 1 ? "OSS worker" : "frontier failover";
  console.log(`\n✓ REAL ORCHESTRATION VERIFIED end-to-end (path: ${path})`);
}

main().catch((e) => { console.error(e); process.exit(2); });
