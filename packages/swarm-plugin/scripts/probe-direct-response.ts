/**
 * Probe the planner directResponse path with a non-coding question.
 * Asks "what model are you" — this used to throw 'no swarm-plan fence found',
 * now should return directResponse and stream as a single frontier_msg.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Conductor, ClaudeFrontier, type WorkerBackend } from "@swarm/core";

async function gitInit(dir: string) {
  for (const args of [["init"], ["config", "user.email", "p@l"], ["config", "user.name", "p"], ["commit", "--allow-empty", "-m", "init"]]) {
    const proc = Bun.spawn(["git", ...args], { cwd: dir, stdout: "pipe", stderr: "pipe" });
    await proc.exited;
  }
}

async function main() {
  const repoRoot = mkdtempSync(join(tmpdir(), "drp-"));
  const swarmHome = mkdtempSync(join(tmpdir(), "drp-home-"));
  await gitInit(repoRoot);

  const frontier = new ClaudeFrontier({ model: "sonnet" });
  const workerBackend: WorkerBackend = { name: "stub", async run() { throw new Error("nope"); } } as WorkerBackend;
  const conductor = new Conductor({ frontier, workerBackend, repoRoot, swarmHome });

  const ac = new AbortController();
  const start = Date.now();
  let sawSecondAskingMessage = false;
  let sawAnswer = false;
  let sawSessionDone = false;
  let frontierMsgs: string[] = [];

  try {
    for await (const u of conductor.run("what model are you", ac.signal)) {
      const ms = Date.now() - start;
      const sample = (u as { chunk?: string }).chunk
        ? `chunk: "${(u as { chunk: string }).chunk.slice(0, 100).replace(/\n/g, "\\n")}"`
        : JSON.stringify(u).slice(0, 120);
      console.log(`  +${ms.toString().padStart(6)}ms  ${u.type.padEnd(20)}  ${sample}`);
      if (u.type === "frontier_msg") {
        frontierMsgs.push((u as { chunk: string }).chunk);
        if ((u as { chunk: string }).chunk.includes("Asking Claude CLI")) sawSecondAskingMessage = true;
      }
      if (u.type === "session_done") sawSessionDone = true;
    }
  } finally {
    try { rmSync(repoRoot, { recursive: true, force: true }); } catch {}
    try { rmSync(swarmHome, { recursive: true, force: true }); } catch {}
  }

  const allText = frontierMsgs.join("");
  if (allText.match(/claude|anthropic|sonnet|model/i)) sawAnswer = true;

  console.log(`\nFINISHED in ${Date.now() - start}ms`);
  console.log(`  sawSessionDone: ${sawSessionDone}`);
  console.log(`  sawAnswer (mentions claude/anthropic/sonnet/model): ${sawAnswer}`);
  console.log(`  sawSecondAskingMessage (= fallback path): ${sawSecondAskingMessage}`);

  if (!sawSessionDone) { console.error("\n✗ FAIL: no session_done"); process.exit(1); }
  if (!sawAnswer) { console.error("\n✗ FAIL: planner did not produce an answer about the model"); process.exit(1); }
  if (sawSecondAskingMessage) {
    console.log("\n⚠  WARNING: fallback claude call still ran — directResponse path was not used");
    process.exit(2);
  }
  console.log("\n✓ directResponse path used — single planner call answered conversationally");
}

main().catch((e) => { console.error(e); process.exit(2); });
