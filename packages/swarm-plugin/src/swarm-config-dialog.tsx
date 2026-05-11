import type { TuiPluginApi } from "@opencode-ai/plugin/tui";
import { loadConfig, saveConfig, type SwarmConfig } from "@swarm/core";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface ShowConfigDialogArgs {
  api: TuiPluginApi;
  swarmHome: string;
  /** Called once the user has finished picking (or cancelled). */
  onDone?: (saved: SwarmConfig | null) => void;
}

type FrontierChoice = "claude" | "codex" | "auto";
type WorkerChoice = "opencode_go" | "ollama" | "auto";

interface ProbeResult {
  ok: boolean;
  message: string;
}

const FRONTIER_OPTIONS: ReadonlyArray<{ value: FrontierChoice; title: string; description: string }> = [
  { value: "auto",   title: "Auto",       description: "Prefer claude if installed; fall back to codex." },
  { value: "claude", title: "Claude CLI", description: "Use the claude CLI as the planner. Reads ~/.claude/ auth." },
  { value: "codex",  title: "Codex CLI",  description: "Use the codex CLI as the planner. Reads $CODEX_HOME." }
];

const WORKER_OPTIONS: ReadonlyArray<{ value: WorkerChoice; title: string; description: string }> = [
  { value: "auto",        title: "Auto",        description: "OpenCode Go if OPENCODE_GO_API_KEY is set, else local Ollama." },
  { value: "opencode_go", title: "OpenCode Go", description: "Cloud worker pool ($10/mo flat). Needs API key." },
  { value: "ollama",      title: "Ollama",      description: "Local worker on http://localhost:11434. Needs ollama running." }
];

/**
 * Probe the frontier CLI by running `<bin> --version`. Quick (<1s) and tells us
 * whether the binary is on PATH. Doesn't validate auth — that comes later when
 * the planner actually runs and produces (or fails to produce) a plan.
 */
async function probeFrontier(choice: FrontierChoice): Promise<ProbeResult> {
  const bins =
    choice === "auto" ? ["claude", "codex"] :
    choice === "claude" ? ["claude"] : ["codex"];

  for (const bin of bins) {
    try {
      const proc = Bun.spawn([bin, "--version"], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      const code = await proc.exited;
      if (code === 0) {
        const out = (await new Response(proc.stdout).text()).trim();
        return { ok: true, message: `${bin}: ${out || "ok"}` };
      }
    } catch {
      // try next bin
    }
  }
  return {
    ok: false,
    message: choice === "auto"
      ? "Neither claude nor codex is on PATH. Install at least one."
      : `${bins[0]} is not on PATH.`
  };
}

/**
 * Probe Ollama by hitting /api/version. 1.5s timeout.
 */
async function probeOllama(): Promise<ProbeResult> {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 1500);
    const res = await fetch("http://localhost:11434/api/version", { signal: ctrl.signal });
    clearTimeout(t);
    if (!res.ok) return { ok: false, message: `Ollama responded ${res.status}.` };
    const v = (await res.json().catch(() => null)) as { version?: string } | null;
    return { ok: true, message: `Ollama ${v?.version ?? "ok"} (don't forget: ollama pull qwen3-coder:7b)` };
  } catch {
    return { ok: false, message: "Ollama isn't running on http://localhost:11434. Start it with `ollama serve`." };
  }
}

/**
 * Probe OpenCode Go with the provided key. 200=ok, 401=alive but bad key.
 */
async function probeOpenCodeGo(baseURL: string, apiKey: string): Promise<ProbeResult> {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 2500);
    const res = await fetch(`${baseURL.replace(/\/$/, "")}/models`, {
      headers: { authorization: `Bearer ${apiKey}` },
      signal: ctrl.signal
    });
    clearTimeout(t);
    if (res.status === 200) return { ok: true, message: "OpenCode Go: authenticated." };
    if (res.status === 401) return { ok: false, message: "OpenCode Go: API key rejected (401). Check it on https://opencode.ai/zen." };
    return { ok: false, message: `OpenCode Go responded ${res.status}.` };
  } catch {
    return { ok: false, message: `OpenCode Go ${baseURL} isn't reachable. Check your network.` };
  }
}

/**
 * Persist the OpenCode Go API key into ~/.config/swarm/.env so it's read on
 * the next bun dev boot. We can't set process.env for the running OpenCode
 * server's child processes, but writing here means the next start works.
 */
function writeOpenCodeGoKeyToEnvFile(apiKey: string): string {
  const dir = join(homedir(), ".config", "swarm");
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const envPath = join(dir, ".env");
  let body = "";
  if (existsSync(envPath)) {
    body = readFileSync(envPath, "utf8")
      .split("\n")
      .filter((line) => !line.startsWith("OPENCODE_GO_API_KEY="))
      .join("\n");
    if (body && !body.endsWith("\n")) body += "\n";
  }
  body += `OPENCODE_GO_API_KEY=${apiKey}\n`;
  writeFileSync(envPath, body, "utf8");
  // Also set in current process so the active session sees it immediately.
  process.env.OPENCODE_GO_API_KEY = apiKey;
  return envPath;
}

/**
 * Two-step picker with probes:
 *   1. Pick frontier → probe CLI on PATH → toast result
 *   2. Pick worker → if opencode_go: prompt for API key (unless already set)
 *      → probe URL+key → save config → toast result
 */
export async function showSwarmConfigDialog(args: ShowConfigDialogArgs): Promise<void> {
  const { api, swarmHome, onDone } = args;
  const current = await loadConfig(swarmHome);

  // Step 1: pick frontier
  api.ui.dialog.replace(() =>
    api.ui.DialogSelect<FrontierChoice>({
      title: "Swarm — frontier (planner)",
      placeholder: "Pick the model that plans tasks",
      current: current.frontier.cli,
      options: FRONTIER_OPTIONS.map((o) => ({
        title: o.title,
        value: o.value,
        description: o.description,
        category: "Frontier"
      })),
      async onSelect(option) {
        if (!option) {
          api.ui.dialog.clear();
          onDone?.(null);
          return;
        }
        const frontierChoice = option.value;

        // Probe the frontier CLI before moving on.
        const fProbe = await probeFrontier(frontierChoice);
        api.ui.toast({
          variant: fProbe.ok ? "success" : "warning",
          message: `Frontier ${fProbe.ok ? "✓" : "✗"}: ${fProbe.message}`,
          duration: 4_000
        });

        // Step 2: pick worker
        showWorkerStep(api, swarmHome, current, frontierChoice, onDone);
      }
    })
  );
}

function showWorkerStep(
  api: TuiPluginApi,
  swarmHome: string,
  current: SwarmConfig,
  frontierChoice: FrontierChoice,
  onDone?: (saved: SwarmConfig | null) => void
): void {
  api.ui.dialog.replace(() =>
    api.ui.DialogSelect<WorkerChoice>({
      title: "Swarm — worker (executor)",
      placeholder: "Pick the model that runs subtasks",
      current: current.workers.defaultBackend,
      options: WORKER_OPTIONS.map((o) => ({
        title: o.title,
        value: o.value,
        description: o.description,
        category: "Worker"
      })),
      onSelect(workerOpt) {
        if (!workerOpt) {
          api.ui.dialog.clear();
          onDone?.(null);
          return;
        }
        const workerChoice = workerOpt.value;

        // OpenCode Go: ensure we have an API key. If env already has one,
        // skip the prompt; otherwise pop a DialogPrompt.
        const needsKey = workerChoice === "opencode_go" && !process.env.OPENCODE_GO_API_KEY;
        if (needsKey) {
          showApiKeyPrompt(api, swarmHome, current, frontierChoice, workerChoice, onDone);
          return;
        }

        // For OpenCode Go, fetch the live model list and let the user pick
        // which model the workers should use. Skip the picker for ollama
        // (qwen3-coder is auto-selected) and auto.
        if (workerChoice === "opencode_go") {
          showModelPickerStep(api, swarmHome, current, frontierChoice, workerChoice, onDone);
          return;
        }

        finishConfig(api, swarmHome, current, frontierChoice, workerChoice, undefined, onDone);
      }
    })
  );
}

/**
 * Fetch the live OpenCode Go /v1/models list, filter to worker-grade ids
 * (the cheap-fast tier — frontier-class models like claude-opus, gpt-5.5,
 * gemini-3.1-pro would burn budget on subtasks), and present a DialogSelect
 * so the user picks which model their workers actually use.
 */
async function fetchOpenCodeGoModels(baseURL: string, apiKey: string): Promise<string[]> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 5_000);
  try {
    const res = await fetch(`${baseURL.replace(/\/$/, "")}/models`, {
      headers: { authorization: `Bearer ${apiKey}` },
      signal: ctrl.signal
    });
    if (!res.ok) return [];
    const body = (await res.json()) as { data?: Array<{ id: string }> };
    return Array.isArray(body.data) ? body.data.map((m) => m.id).filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  } finally {
    clearTimeout(t);
  }
}

/**
 * Heuristic split: workers handle cheap subtasks, frontier-class models
 * burn budget. The frontier (claude-cli or codex-cli) handles the hard
 * subtasks separately, so we don't need the user picking opus / sonnet
 * here. Recommend the small/cheap/free families.
 */
function categorizeModelId(id: string): { tier: "free" | "worker" | "frontier" | "other"; description: string } {
  if (id === "big-pickle" || id.endsWith("-free")) return { tier: "free", description: "Free tier" };
  if (/^(glm|kimi|minimax|qwen|gpt-5(\.[0-9])?-(nano|mini)|gpt-5-nano)/i.test(id)) {
    return { tier: "worker", description: "Worker-grade (cheap, fast)" };
  }
  if (/^(claude-(opus|sonnet|haiku)|gemini-3|gpt-5(\.[0-9]+)?-(pro|codex)|gpt-5\.[0-9]+$|gpt-5$)/i.test(id)) {
    return { tier: "frontier", description: "Frontier-class (expensive — overkill for workers)" };
  }
  return { tier: "other", description: "" };
}

function showModelPickerStep(
  api: TuiPluginApi,
  swarmHome: string,
  current: SwarmConfig,
  frontierChoice: FrontierChoice,
  workerChoice: WorkerChoice,
  onDone?: (saved: SwarmConfig | null) => void
): void {
  // Show a "loading…" dialog while we fetch.
  api.ui.dialog.replace(() =>
    api.ui.DialogConfirm({
      title: "Loading OpenCode Go model list…",
      message: "Fetching available worker models from opencode.ai/zen/v1/models.",
      onConfirm() { api.ui.dialog.clear(); onDone?.(null); },
      onCancel() { api.ui.dialog.clear(); onDone?.(null); }
    })
  );

  void (async () => {
    const apiKey = process.env.OPENCODE_GO_API_KEY ?? "";
    const ids = await fetchOpenCodeGoModels(current.workers.openCodeGoBaseUrl, apiKey);
    if (ids.length === 0) {
      api.ui.dialog.clear();
      api.ui.toast({
        variant: "warning",
        message: "Could not fetch OpenCode Go model list — keeping current defaults.",
        duration: 6_000
      });
      finishConfig(api, swarmHome, current, frontierChoice, workerChoice, undefined, onDone);
      return;
    }

    // Sort: free first, then worker, then everything else, then frontier last.
    const tierRank = { free: 0, worker: 1, other: 2, frontier: 3 } as const;
    const sorted = [...ids].sort((a, b) => {
      const ra = tierRank[categorizeModelId(a).tier];
      const rb = tierRank[categorizeModelId(b).tier];
      return ra - rb || a.localeCompare(b);
    });

    api.ui.dialog.replace(() =>
      api.ui.DialogSelect<string>({
        title: "Swarm — pick worker model (OpenCode Go)",
        placeholder: "Cheap models recommended; frontier-class is overkill for workers",
        current: current.workers.modelPriority[0],
        options: sorted.map((id) => {
          const { tier, description } = categorizeModelId(id);
          return {
            title: id,
            value: id,
            description,
            category:
              tier === "free" ? "Free tier" :
              tier === "worker" ? "Worker-grade" :
              tier === "frontier" ? "Frontier (expensive)" :
              "Other"
          };
        }),
        onSelect(picked) {
          if (!picked) {
            api.ui.dialog.clear();
            onDone?.(null);
            return;
          }
          finishConfig(api, swarmHome, current, frontierChoice, workerChoice, picked.value, onDone);
        }
      })
    );
  })();
}

function showApiKeyPrompt(
  api: TuiPluginApi,
  swarmHome: string,
  current: SwarmConfig,
  frontierChoice: FrontierChoice,
  workerChoice: WorkerChoice,
  onDone?: (saved: SwarmConfig | null) => void
): void {
  api.ui.dialog.replace(() =>
    api.ui.DialogPrompt({
      title: "OpenCode Go API key",
      placeholder: "sk-... (https://opencode.ai/zen)",
      onConfirm(value) {
        api.ui.dialog.clear();
        const trimmed = value.trim();
        if (!trimmed) {
          api.ui.toast({ variant: "warning", message: "API key required for OpenCode Go. Cancelled." });
          onDone?.(null);
          return;
        }
        const path = writeOpenCodeGoKeyToEnvFile(trimmed);
        api.ui.toast({
          variant: "info",
          message: `API key saved to ${path}. Restart bun dev to make sure all worker subprocesses pick it up.`,
          duration: 6_000
        });
        // Now that the key is set, the model picker can fetch /v1/models.
        if (workerChoice === "opencode_go") {
          showModelPickerStep(api, swarmHome, current, frontierChoice, workerChoice, onDone);
        } else {
          finishConfig(api, swarmHome, current, frontierChoice, workerChoice, undefined, onDone);
        }
      },
      onCancel() {
        api.ui.dialog.clear();
        onDone?.(null);
      }
    })
  );
}

async function finishConfig(
  api: TuiPluginApi,
  swarmHome: string,
  current: SwarmConfig,
  frontierChoice: FrontierChoice,
  workerChoice: WorkerChoice,
  pickedModelId: string | undefined,
  onDone?: (saved: SwarmConfig | null) => void
): Promise<void> {
  // If the user picked a specific OpenCode Go model, put it FIRST in the
  // priority list so workers actually use it. Keep the existing fallbacks
  // below in case the picked model is temporarily unavailable.
  let modelPriority = current.workers.modelPriority;
  if (pickedModelId) {
    const filtered = modelPriority.filter((id) => id !== pickedModelId);
    modelPriority = [pickedModelId, ...filtered];
  }
  const next: SwarmConfig = {
    frontier: { ...current.frontier, cli: frontierChoice },
    workers: { ...current.workers, defaultBackend: workerChoice, modelPriority }
  };
  await saveConfig(swarmHome, next);

  // Probe the worker now that everything is in place.
  let wProbe: ProbeResult;
  if (workerChoice === "ollama") {
    wProbe = await probeOllama();
  } else if (workerChoice === "opencode_go") {
    wProbe = await probeOpenCodeGo(next.workers.openCodeGoBaseUrl, process.env.OPENCODE_GO_API_KEY ?? "");
  } else {
    // auto: probe whichever path will actually be used
    wProbe = process.env.OPENCODE_GO_API_KEY
      ? await probeOpenCodeGo(next.workers.openCodeGoBaseUrl, process.env.OPENCODE_GO_API_KEY)
      : await probeOllama();
  }

  api.ui.dialog.clear();
  api.ui.toast({
    variant: wProbe.ok ? "success" : "warning",
    message: `Worker ${wProbe.ok ? "✓" : "✗"}: ${wProbe.message}`,
    duration: 6_000
  });
  api.ui.toast({
    variant: "info",
    message: `Swarm config saved: frontier=${frontierChoice}, worker=${workerChoice}.`
  });
  onDone?.(next);
}
