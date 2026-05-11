/**
 * Probe: boot opencode TUI without the swarm plugin and verify the process
 * starts cleanly. Manual eyeballing follows: scroll + fullscreen should work
 * exactly as vanilla OpenCode does.
 *
 * This is "smoke" not "assertion": we cannot inspect TUI render output
 * programmatically across Windows Terminal without playwright-style coupling
 * we don't have. The probe at minimum confirms the binary starts.
 */
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

async function main() {
  const proc = spawn("bun", ["packages/opencode/src/index.ts"], {
    env: { ...process.env, OPENCODE_DISABLE_SWARM_PLUGIN: "1" },
    cwd: process.cwd(),
    stdio: ["ignore", "pipe", "pipe"]
  });
  let started = false;
  proc.stdout.on("data", (chunk: Buffer) => {
    const text = chunk.toString();
    if (text.includes("opencode") || text.includes("ready") || text.includes("home")) started = true;
  });
  await delay(8_000);
  proc.kill();
  if (!started) {
    console.error("✗ FAIL: opencode did not produce expected stdout in 8s");
    process.exit(1);
  }
  console.log("✓ opencode boots without the swarm plugin");
}

main().catch((e) => { console.error(e); process.exit(2); });
