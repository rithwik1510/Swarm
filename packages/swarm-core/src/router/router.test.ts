import { test, expect } from "bun:test";
import { Router } from "./index.ts";
import type { Subtask } from "../frontier/types.ts";

const easy: Subtask = { id: "t1", desc: "rename", complexity: "easy", fileSet: ["a.ts"], dependsOn: [] };
const medium: Subtask = { id: "t2", desc: "test", complexity: "medium", fileSet: ["b.ts"], dependsOn: [] };
const hard: Subtask = { id: "t3", desc: "auth refactor", complexity: "hard", fileSet: ["auth.ts"], dependsOn: [] };
const overlap: Subtask = { id: "t4", desc: "edit", complexity: "easy", fileSet: ["a.ts", "c.ts"], dependsOn: [] };

test("router classifies easy/medium → worker, hard/extra-hard → frontier", () => {
  const r = new Router();
  expect(r.classify(easy)).toBe("worker");
  expect(r.classify(medium)).toBe("worker");
  expect(r.classify(hard)).toBe("frontier");
  expect(r.classify({ ...hard, complexity: "extra-hard" })).toBe("frontier");
});

test("router enforces file-set disjointness across in-flight workers", () => {
  const r = new Router();
  expect(r.canDispatch(easy)).toBe(true);
  r.reserve("w1", easy.fileSet);
  expect(r.canDispatch(overlap)).toBe(false);
  expect(r.canDispatch(medium)).toBe(true);
  r.release("w1");
  expect(r.canDispatch(overlap)).toBe(true);
});

test("router retags failed easy → hard for frontier requeue", () => {
  const r = new Router();
  const retagged = r.retagAsHard(easy);
  expect(retagged.complexity).toBe("hard");
  expect(retagged.id).toBe(easy.id);
});
