import { For, Show, type Accessor } from "solid-js";
import type { TuiThemeCurrent } from "@opencode-ai/plugin/tui";
import { SwarmSession, type WorkerTile } from "./session.ts";

export interface SidebarWorkersProps {
  theme: Accessor<TuiThemeCurrent>;
}

function rgbaToHex(c: TuiThemeCurrent[keyof TuiThemeCurrent]): string {
  if (typeof c === "number") return "#ffffff";
  const r = Math.round((c.r ?? 1) * 255).toString(16).padStart(2, "0");
  const g = Math.round((c.g ?? 1) * 255).toString(16).padStart(2, "0");
  const b = Math.round((c.b ?? 1) * 255).toString(16).padStart(2, "0");
  return `#${r}${g}${b}`;
}

function statusGlyph(s: WorkerTile["status"]): string {
  if (s === "running") return "●";
  if (s === "done") return "✓";
  if (s === "failed") return "✗";
  return "○";
}

export function SidebarWorkers(props: SidebarWorkersProps) {
  return (
    <Show when={SwarmSession.workers().length > 0}>
      <box flexDirection="column" paddingLeft={1} paddingRight={1} marginTop={1}>
        <text fg={rgbaToHex(props.theme().accent)}>WORKERS</text>
        <For each={SwarmSession.workers()}>
          {(w) => (
            <box flexDirection="column" marginTop={1}>
              <box flexDirection="row" gap={1}>
                <text fg={rgbaToHex(props.theme().accent)}>{statusGlyph(w.status)}</text>
                <text fg={rgbaToHex(props.theme().text)}>{w.id}</text>
                <text fg={rgbaToHex(props.theme().textMuted)}>{w.modelName}</text>
              </box>
              <box paddingLeft={2}>
                <text fg={rgbaToHex(props.theme().textMuted)}>{w.taskOneLiner}</text>
              </box>
              <Show when={w.stdoutTail.length > 0}>
                <For each={w.stdoutTail}>
                  {(line) => (
                    <box paddingLeft={2}>
                      <text fg={rgbaToHex(props.theme().textMuted)}>{line.replace(/\r/g, "").slice(0, 60)}</text>
                    </box>
                  )}
                </For>
              </Show>
              <Show when={w.status === "done"}>
                <box paddingLeft={2}>
                  <text fg={rgbaToHex(props.theme().success)}>${w.costUsd.toFixed(3)}</text>
                </box>
              </Show>
              <Show when={w.rescuedBy}>
                <box paddingLeft={2}>
                  <text fg={rgbaToHex(props.theme().success)}>
                    {`↳ rescued by frontier (${w.rescuedBy!.model})`}
                  </text>
                </box>
              </Show>
            </box>
          )}
        </For>
      </box>
    </Show>
  );
}
