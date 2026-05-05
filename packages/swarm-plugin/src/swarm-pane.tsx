import { For, Show, createMemo, type Accessor } from "solid-js";
import type { TuiThemeCurrent } from "@opencode-ai/plugin/tui";

export interface WorkerTileData {
  id: string;
  modelName: string;
  taskOneLiner: string;
  status: "queued" | "running" | "done" | "failed";
  stdoutTail: string[];
}

export interface SwarmPaneProps {
  userTask: Accessor<string>;
  frontierLabel: Accessor<string>;
  workerBackendName: Accessor<string>;
  frontierTranscript: Accessor<string[]>;
  workers: Accessor<WorkerTileData[]>;
  costFrontierUsd: Accessor<number>;
  costWorkersUsd: Accessor<number>;
  costSavedVsAllFrontier: Accessor<number>;
  theme: Accessor<TuiThemeCurrent>;
}

type RGBA = { r: number; g: number; b: number; a?: number };

function rgbaToHex(c: TuiThemeCurrent[keyof TuiThemeCurrent]): string {
  if (typeof c === "number") return "#ffffff";
  const rgba = c as RGBA;
  const r = Math.round((rgba.r ?? 1) * 255).toString(16).padStart(2, "0");
  const g = Math.round((rgba.g ?? 1) * 255).toString(16).padStart(2, "0");
  const b = Math.round((rgba.b ?? 1) * 255).toString(16).padStart(2, "0");
  return `#${r}${g}${b}`;
}

function statusColor(theme: TuiThemeCurrent, s: WorkerTileData["status"]): string {
  switch (s) {
    case "queued": return rgbaToHex(theme.textMuted);
    case "running": return rgbaToHex(theme.warning);
    case "done": return rgbaToHex(theme.success);
    case "failed": return rgbaToHex(theme.error);
  }
}

function WorkerTile(props: { data: WorkerTileData; theme: TuiThemeCurrent }) {
  return (
    <box flexDirection="column" flexBasis={0} flexGrow={1} borderStyle="single" padding={1} gap={0}>
      <box flexDirection="row" gap={1}>
        <text fg={statusColor(props.theme, props.data.status)}>●</text>
        <text>{props.data.modelName}</text>
      </box>
      <text fg={rgbaToHex(props.theme.textMuted)}>{props.data.taskOneLiner}</text>
      <box flexDirection="column" marginTop={1}>
        <For each={props.data.stdoutTail.slice(-6)}>
          {(line) => <text fg={rgbaToHex(props.theme.textMuted)}>{line}</text>}
        </For>
      </box>
    </box>
  );
}

function WorkerGrid(props: { workers: WorkerTileData[]; theme: TuiThemeCurrent }) {
  const rows = createMemo(() => {
    const w = props.workers;
    return { top: w.slice(0, 2), bottom: w.slice(2, 4) };
  });
  return (
    <box flexDirection="column" flexGrow={1} gap={1}>
      <Show
        when={props.workers.length > 0}
        fallback={
          <box flexDirection="column" alignItems="center" justifyContent="center" flexGrow={1}>
            <text fg={rgbaToHex(props.theme.textMuted)}>No workers yet — Frontier is planning.</text>
          </box>
        }
      >
        <box flexDirection="row" flexBasis={0} flexGrow={1} gap={1}>
          <For each={rows().top}>{(w) => <WorkerTile data={w} theme={props.theme} />}</For>
        </box>
        <Show when={rows().bottom.length > 0}>
          <box flexDirection="row" flexBasis={0} flexGrow={1} gap={1}>
            <For each={rows().bottom}>{(w) => <WorkerTile data={w} theme={props.theme} />}</For>
          </box>
        </Show>
      </Show>
    </box>
  );
}

function FrontierPane(props: { lines: string[]; label: string; theme: TuiThemeCurrent }) {
  return (
    <box flexDirection="column" flexBasis={0} flexGrow={1} borderStyle="single" padding={1}>
      <box marginBottom={1}>
        <text>Frontier {props.label ? `— ${props.label}` : ""}</text>
      </box>
      <For each={props.lines}>{(line) => <text>{line}</text>}</For>
    </box>
  );
}

function StatusHeader(props: { frontierLabel: string; workerBackend: string; cost: number; theme: TuiThemeCurrent }) {
  const fmt = (n: number) => `$${n.toFixed(2)}`;
  return (
    <box flexDirection="row" justifyContent="space-between" paddingLeft={1} paddingRight={1}>
      <text fg={rgbaToHex(props.theme.accent)}>[Swarm]</text>
      <text fg={rgbaToHex(props.theme.textMuted)}>frontier: {props.frontierLabel || "—"}</text>
      <text fg={rgbaToHex(props.theme.textMuted)}>workers: {props.workerBackend || "—"}</text>
      <text fg={rgbaToHex(props.theme.textMuted)}>cost: {fmt(props.cost)}</text>
    </box>
  );
}

function CostFooter(props: { f: number; w: number; saved: number; theme: TuiThemeCurrent }) {
  const fmt = (n: number) => `$${n.toFixed(2)}`;
  return (
    <box flexDirection="row" justifyContent="space-between" paddingLeft={1} paddingRight={1}>
      <text fg={rgbaToHex(props.theme.textMuted)}>Frontier {fmt(props.f)}</text>
      <text fg={rgbaToHex(props.theme.textMuted)}>Workers {fmt(props.w)}</text>
      <text fg={rgbaToHex(props.theme.success)}>Saved vs all-frontier {fmt(props.saved)}</text>
    </box>
  );
}

export function SwarmPane(props: SwarmPaneProps) {
  const totalCost = createMemo(() => props.costFrontierUsd() + props.costWorkersUsd());
  return (
    <box flexDirection="column" width="100%" height="100%">
      <StatusHeader frontierLabel={props.frontierLabel()} workerBackend={props.workerBackendName()} cost={totalCost()} theme={props.theme()} />
      <box paddingLeft={1} paddingRight={1} marginBottom={1}>
        <text>Task: {props.userTask()}</text>
      </box>
      <box flexDirection="row" flexBasis={0} flexGrow={1} gap={1}>
        <FrontierPane lines={props.frontierTranscript()} label={props.frontierLabel()} theme={props.theme()} />
        <WorkerGrid workers={props.workers()} theme={props.theme()} />
      </box>
      <CostFooter f={props.costFrontierUsd()} w={props.costWorkersUsd()} saved={props.costSavedVsAllFrontier()} theme={props.theme()} />
    </box>
  );
}
