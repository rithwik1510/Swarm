/**
 * Phase 3 live smoke. Requires:
 *   - claude CLI installed and logged in
 *   - OPENCODE_GO_API_KEY env var set (or this falls back to ollama, which
 *     also needs to be running with qwen3-coder:7b pulled)
 *
 * NOT run in CI. Manual verification before each release.
 *
 * Run: cd packages/swarm-core && bun run examples/live-smoke/main.ts
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execSync } from "node:child_process";
import {
  Conductor, openStore, applyUpdateToStore, newId,
  loadConfig, preflightCheck,
  type BridgeContext
} from "../../src/index.ts";

// Build a tiny throwaway git repo.
const repo = mkdtempSync(join(tmpdir(), "live-smoke-"));
const home = mkdtempSync(join(tmpdir(), "live-smoke-home-"));
execSync("git init -b main", { cwd: repo, stdio: "ignore" });
execSync('git config user.email "live@smoke"', { cwd: repo, stdio: "ignore" });
execSync('git config user.name "live"', { cwd: repo, stdio: "ignore" });
writeFileSync(join(repo, "hello.ts"), "export function hello() { return 'world'; }\n");
execSync("git add . && git commit -m init", { cwd: repo, stdio: "ignore" });

const cfg = await loadConfig(home);
const pre = await preflightCheck(cfg);
if (!pre.ok) { console.error("PREFLIGHT FAIL:", pre.reason); process.exit(2); }
console.log("PREFLIGHT:", pre.resolved.summary);

const store = openStore({ path: join(home, "sessions.db") });
const conductor = new Conductor({
  frontier: pre.resolved.frontier,
  workerBackend: pre.resolved.workerBackend,
  repoRoot: repo,
  swarmHome: home,
  rebaseIntervalMs: 60_000
});
const ac = new AbortController();

const ctx: BridgeContext = {
  sessionId: newId(),
  turnId: newId(),
  projectName: "live-smoke",
  projectPath: repo,
  frontierCli: pre.resolved.frontierCli,
  workerIdToRowId: new Map(),
  workerStdouts: new Map(),
  frontierTranscript: { value: "" }
};

const userTask = "Add a JSDoc comment to the hello() function in hello.ts saying it returns the string 'world'.";

console.log("\nRUNNING:", userTask, "\n");
let count = 0;
for await (const u of conductor.run(userTask, ac.signal)) {
  await applyUpdateToStore(store, u, ctx);
  if (u.type === "frontier_msg" || u.type === "worker_progress") {
    process.stdout.write(".");
  } else {
    console.log("\n[" + u.type + "]", JSON.stringify(u).slice(0, 200));
  }
  count++;
}
console.log(`\nemitted ${count} events.`);

const sessions = await store.recentSessions(10);
if (sessions.length !== 1) {
  console.error("expected 1 session, got", sessions.length);
  process.exit(1);
}
console.log(`persisted: ${sessions[0].id} cost=$${sessions[0].totalCostUsd}`);

store.close();
console.log("\nlive smoke OK.");
