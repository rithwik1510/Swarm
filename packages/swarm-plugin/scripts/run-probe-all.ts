/**
 * Run every probe in sequence. Exit 0 only if ALL pass.
 * Probes that require external state (real claude CLI, real OpenCode Go key)
 * may skip — skipping does NOT cause the aggregator to fail, but a true
 * failure does.
 */
import { spawn } from "node:child_process";

const probes = [
  "probe-conductor.ts",
  "probe-sse.ts",
  "probe-direct-response.ts",
  "probe-orchestration.ts",
  "probe-no-plugin.ts",
  "probe-orchestration-real.ts"
];

async function runOne(name: string): Promise<{ name: string; code: number; out: string }> {
  return new Promise((resolve) => {
    const proc = spawn("bun", ["run", `packages/swarm-plugin/scripts/${name}`], {
      stdio: ["ignore", "pipe", "pipe"]
    });
    let out = "";
    proc.stdout.on("data", (b: Buffer) => out += b.toString());
    proc.stderr.on("data", (b: Buffer) => out += b.toString());
    proc.on("close", (code) => resolve({ name, code: code ?? 1, out }));
  });
}

async function main() {
  const results: Array<{ name: string; code: number; out: string }> = [];
  for (const p of probes) {
    process.stdout.write(`Running ${p}... `);
    const r = await runOne(p);
    results.push(r);
    process.stdout.write(r.code === 0 ? "PASS\n" : `FAIL (exit ${r.code})\n`);
  }
  console.log("\n=== Summary ===");
  for (const r of results) {
    const status = r.code === 0 ? "PASS" : "FAIL";
    console.log(`  ${status}  ${r.name}`);
  }
  const failed = results.filter((r) => r.code !== 0);
  if (failed.length > 0) {
    console.log(`\n${failed.length} probe(s) failed. Output of the first failure:\n`);
    console.log(failed[0]!.out);
    process.exit(1);
  }
  console.log("\nAll probes pass.");
}

main();
