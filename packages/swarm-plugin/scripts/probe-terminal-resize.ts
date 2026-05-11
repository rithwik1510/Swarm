/**
 * Terminal-resize probe. Run from Windows Terminal:
 *   bun run packages/swarm-plugin/scripts/probe-terminal-resize.ts
 *
 * Then maximize the terminal window. If the printed columns/rows change,
 * Bun on Windows DOES detect terminal resize correctly — fullscreen-broken-
 * in-our-fork is then opentui or app-level, NOT a Bun runtime limitation.
 *
 * If the numbers DON'T change after maximizing, Bun isn't getting the
 * resize event from Windows Terminal — fundamental runtime issue, separate
 * track.
 *
 * Press Ctrl+C to exit.
 */
function print() {
  const cols = (process.stdout as { columns?: number }).columns ?? -1;
  const rows = (process.stdout as { rows?: number }).rows ?? -1;
  const ts = new Date().toISOString().slice(11, 19);
  console.log(`[${ts}] columns=${cols} rows=${rows}`);
}

print();
process.stdout.on("resize", () => {
  console.log("→ resize event fired");
  print();
});

console.log("Probe running. Maximize the window now. Ctrl+C to quit.");
// Keep alive
setInterval(() => {}, 1_000);
