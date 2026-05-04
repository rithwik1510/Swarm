import { test, expect } from "bun:test";
import { Router } from "../router/index.ts";
import { pickNextWorkerSubtask, pickNextFrontierSubtask } from "./dispatch.ts";
import type { Subtask } from "../frontier/types.ts";

const sub = (over: Partial<Subtask>): Subtask => ({
  id:"x", desc:"", complexity:"easy", fileSet:[], dependsOn:[], ...over
});

test("returns first eligible worker subtask", () => {
  const r = new Router();
  expect(pickNextWorkerSubtask(
    [sub({id:"a",fileSet:["a.ts"]}), sub({id:"b",fileSet:["b.ts"]})],
    new Set(), new Set(), r
  )?.id).toBe("a");
});

test("skips subtask with unmet dependency", () => {
  const r = new Router();
  const plan = [sub({id:"b",fileSet:["b.ts"],dependsOn:["a"]}), sub({id:"a",fileSet:["a.ts"]})];
  expect(pickNextWorkerSubtask(plan, new Set(), new Set(), r)?.id).toBe("a");
  expect(pickNextWorkerSubtask(plan, new Set(["a"]), new Set(), r)?.id).toBe("b");
});

test("skips subtask whose files overlap in-flight worker", () => {
  const r = new Router();
  r.reserve("w1", ["shared.ts"]);
  expect(pickNextWorkerSubtask(
    [sub({id:"a",fileSet:["shared.ts"]}), sub({id:"b",fileSet:["other.ts"]})],
    new Set(), new Set(), r
  )?.id).toBe("b");
});

test("skips already-running and already-completed subtasks", () => {
  const r = new Router();
  expect(pickNextWorkerSubtask(
    [sub({id:"a",fileSet:["a"]}), sub({id:"b",fileSet:["b"]}), sub({id:"c",fileSet:["c"]})],
    new Set(["a"]), new Set(["b"]), r
  )?.id).toBe("c");
});

test("ignores hard subtasks (those go to frontier)", () => {
  const r = new Router();
  expect(pickNextWorkerSubtask(
    [sub({id:"a",complexity:"hard",fileSet:["a"]}), sub({id:"b",fileSet:["b"]})],
    new Set(), new Set(), r
  )?.id).toBe("b");
});

test("pickNextFrontierSubtask returns hard subtasks only", () => {
  expect(pickNextFrontierSubtask(
    [sub({id:"a",complexity:"easy"}), sub({id:"b",complexity:"hard"})],
    new Set(), new Set()
  )?.id).toBe("b");
});
