import { test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "../persist/store.ts";
import { newId } from "../ipc/id.ts";
import { pruneOrphanWorktrees } from "./cleanup.ts";

test("pruneOrphanWorktrees removes dirs with no session row", async () => {
  const home = mkdtempSync(join(tmpdir(), "cleanup-"));
  const orphan = join(home, "sess-01HORPHAN");
  mkdirSync(orphan, { recursive: true });
  const store = openStore({ path: ":memory:" });
  const r = await pruneOrphanWorktrees(home, store);
  expect(existsSync(orphan)).toBe(false);
  expect(r.removed).toContain(orphan);
  store.close();
});

test("pruneOrphanWorktrees removes dirs whose session has endedAt set", async () => {
  const home = mkdtempSync(join(tmpdir(), "cleanup-"));
  const store = openStore({ path: ":memory:" });
  const sid = newId();
  const dir = join(home, `sess-${sid}`);
  mkdirSync(dir, { recursive: true });
  await store.insertSession({ id: sid, projectName: "p", projectPath: "/x", startedAt: Date.now(), userTask: "t", frontierCli: "claude" });
  await store.endSession(sid, Date.now(), null, 0);
  const r = await pruneOrphanWorktrees(home, store);
  expect(existsSync(dir)).toBe(false);
  expect(r.removed).toContain(dir);
  store.close();
});

test("pruneOrphanWorktrees PRESERVES dirs whose session is active (endedAt null)", async () => {
  const home = mkdtempSync(join(tmpdir(), "cleanup-"));
  const store = openStore({ path: ":memory:" });
  const sid = newId();
  const dir = join(home, `sess-${sid}`);
  mkdirSync(dir, { recursive: true });
  await store.insertSession({ id: sid, projectName: "p", projectPath: "/x", startedAt: Date.now(), userTask: "t", frontierCli: "claude" });
  // No endSession call — session is "active"
  const r = await pruneOrphanWorktrees(home, store);
  expect(existsSync(dir)).toBe(true);
  expect(r.preserved).toContain(dir);
  store.close();
});
