/**
 * E2E probe of the Conductor empty-plan path with the REAL claude CLI.
 * Run with:
 *   bun run packages/swarm-plugin/scripts/probe-conductor.ts
 *
 * Creates a temp git repo, runs Conductor("hi"), prints every event with
 * elapsed time, asserts session_done arrives within 60s.
 */
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Conductor, ClaudeFrontier, OpenCodeGoBackend, type WorkerBackend } from "@swarm/core";

async function gitInit(dir: string) {
  for (const args of [["init"], ["config", "user.email", "probe@local"], ["config", "user.name", "probe"], ["commit", "--allow-empty", "-m", "init"]]) {
    const p = Bun.spawn(["git", ...args], { cwd: dir, stdout: "pipe", stderr: "pipe" });
    await p.exited;
  }
}

async function main() {
  const repoRoot = mkdtempSync(join(tmpdir(), "swarm-probe-"));
  const swarmHome = mkdtempSync(join(tmpdir(), "swarm-home-"));
  console.log(`repoRoot: ${repoRoot}`);
  console.log(`swarmHome: ${swarmHome}`);
  await gitInit(repoRoot);

  const frontier = new ClaudeFrontier({ model: "sonnet" });

  // Stub WorkerBackend — empty plan path should never invoke it.
  const workerBackend: WorkerBackend = {
    name: "stub",
    async run() { throw new Error("worker should not be called for empty plan"); }
  } as WorkerBackend;

  const conductor = new Conductor({ frontier, workerBackend, repoRoot, swarmHome });

  const ac = new AbortController();
  const start = Date.now();
  const events: Array<{ ms: number; type: string; sample: string }> = [];

  const deadline = setTimeout(() => {
    console.error(`\n⏱  TIMEOUT after 90s — aborting`);
    ac.abort();
  }, 90_000);

  let sawSessionDone = false;
  let sawFrontierMsg = false;
  try {
    for await (const u of conductor.run("hi", ac.signal)) {
      const ms = Date.now() - start;
      const sample = (u as { chunk?: string }).chunk
        ? `chunk: "${(u as { chunk: string }).chunk.slice(0, 80).replace(/\n/g, "\\n")}"`
        : JSON.stringify(u).slice(0, 120);
      events.push({ ms, type: u.type, sample });
      console.log(`  +${ms.toString().padStart(6)}ms  ${u.type.padEnd(20)}  ${sample}`);
      if (u.type === "session_done") sawSessionDone = true;
      if (u.type === "frontier_msg") sawFrontierMsg = true;
    }
  } catch (e) {
    console.error("\nERROR thrown by run():", (e as Error).message);
  } finally {
    clearTimeout(deadline);
  }

  const totalMs = Date.now() - start;
  console.log(`\nFINISHED in ${totalMs}ms`);
  console.log(`  sawFrontierMsg: ${sawFrontierMsg}`);
  console.log(`  sawSessionDone: ${sawSessionDone}`);
  console.log(`  total events: ${events.length}`);

  // cleanup
  try { rmSync(repoRoot, { recursive: true, force: true }); } catch {}
  try { rmSync(swarmHome, { recursive: true, force: true }); } catch {}

  if (!sawSessionDone) {
    console.error("\n✗ FAIL: session_done was NEVER yielded — this is the freeze bug.");
    process.exit(1);
  }
  if (!sawFrontierMsg) {
    console.error("\n✗ FAIL: no frontier_msg events — chat path didn't run.");
    process.exit(1);
  }
  console.log("\n✓ session_done arrived — empty-plan path completes end-to-end.");
}

main().catch((e) => { console.error(e); process.exit(2); });
