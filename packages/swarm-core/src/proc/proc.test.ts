import { test, expect } from "bun:test";
import { extractFencedJson, extractLastJsonObject } from "./index.ts";

test("extractFencedJson pulls a single fence", () => {
  const txt = `Some prose
\`\`\`swarm-plan
[{"id":"t1","desc":"x","complexity":"easy","fileSet":[],"dependsOn":[]}]
\`\`\`
trailing`;
  const blocks = extractFencedJson(txt, "swarm-plan");
  expect(blocks.length).toBe(1);
  expect((blocks[0] as Array<{ id: string }>)[0].id).toBe("t1");
});

test("extractFencedJson ignores malformed JSON inside the fence", () => {
  const txt = "```swarm-plan\nnot json at all\n```";
  expect(extractFencedJson(txt, "swarm-plan")).toEqual([]);
});

test("extractLastJsonObject finds the last single-line JSON envelope", () => {
  const txt = `prose noise
{"type":"result","is_error":false,"result":"ok"}`;
  const env = extractLastJsonObject(txt);
  expect(env).toEqual({ type: "result", is_error: false, result: "ok" });
});

test("extractLastJsonObject returns null when no envelope is present", () => {
  expect(extractLastJsonObject("just prose")).toBeNull();
});
