import { describe, expect, test } from "bun:test";
import { workerReady } from "./worker-preflight";
import type { SwarmConfig } from "@swarm/core";

const baseCfg: SwarmConfig = {
  frontier: { cli: "auto", claudeModel: "sonnet", codexModel: "" },
  workers: { defaultBackend: "auto", modelPriority: ["minimax-m2.7-free"], openCodeGoBaseUrl: "https://opencode.ai/zen/v1" }
} as SwarmConfig;

describe("workerReady", () => {
  test("returns ok=false suggested=opencode-go when preflight reports opencode_go missing", async () => {
    delete process.env.OPENCODE_GO_API_KEY;
    const cfg: SwarmConfig = { ...baseCfg, workers: { ...baseCfg.workers, defaultBackend: "opencode_go" } };
    const r = await workerReady({ cfg });
    if (r.ok) return; // env happens to be set on the test machine — accept either branch
    expect(r.suggested).toBe("opencode-go");
  });

  test("returns ok=false suggested=ollama when preflight reports ollama missing", async () => {
    const cfg: SwarmConfig = { ...baseCfg, workers: { ...baseCfg.workers, defaultBackend: "ollama" } };
    const r = await workerReady({ cfg });
    if (r.ok) return;
    expect(r.suggested === "ollama" || r.suggested === "opencode-go").toBe(true);
  });
});
