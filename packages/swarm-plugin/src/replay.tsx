import { createSignal, createEffect, For, Show, type Accessor, type Component } from "solid-js";
import type { TuiThemeCurrent } from "@opencode-ai/plugin/tui";
import type { SwarmStore, Session, WorkerRow } from "@swarm/core";

export interface ReplayProps {
  store: Accessor<SwarmStore | null>;
  sessionId: Accessor<string>;
  theme: Accessor<TuiThemeCurrent>;
  onBack: () => void;
}

function rgbaToHex(c: TuiThemeCurrent[keyof TuiThemeCurrent]): string {
  if (typeof c === "number") return "#ffffff";
  const r = Math.round((c.r ?? 1) * 255).toString(16).padStart(2, "0");
  const g = Math.round((c.g ?? 1) * 255).toString(16).padStart(2, "0");
  const b = Math.round((c.b ?? 1) * 255).toString(16).padStart(2, "0");
  return `#${r}${g}${b}`;
}

export function Replay(props: ReplayProps) {
  const [session, setSession] = createSignal<Session | null>(null);
  const [workerRows, setWorkerRows] = createSignal<WorkerRow[]>([]);

  createEffect(async () => {
    const s = props.store();
    if (!s) return;
    const sid = props.sessionId();
    setSession(await s.getSession(sid));
    setWorkerRows(await s.getWorkers(sid));
  });

  function handleKey(name: string): void {
    if (name === "esc" || name === "q") props.onBack();
  }
  (globalThis as unknown as Record<string, unknown>).__swarmReplayKey = handleKey;

  return (
    <box flexDirection="column" width="100%" height="100%">
      <box paddingLeft={1} paddingRight={1} marginBottom={1}>
        <text fg={rgbaToHex(props.theme().accent)}>
          [Swarm] Replay — {session()?.userTask ?? "..."}
        </text>
      </box>
      <Show when={session()}>
        {(s: Accessor<Session>) => (
          <box paddingLeft={1} paddingRight={1} marginBottom={1}>
            <text fg={rgbaToHex(props.theme().textMuted)}>
              {`started ${new Date(s().startedAt).toLocaleString()} · cost $${s().totalCostUsd.toFixed(3)}`}
            </text>
          </box>
        )}
      </Show>
      <box flexDirection="column" flexGrow={1} paddingLeft={1} paddingRight={1} borderStyle="single">
        <text fg={rgbaToHex(props.theme().accent)}>Workers</text>
        <For each={workerRows()}>
          {(w) => (
            <box flexDirection="column" marginTop={1}>
              <text fg={rgbaToHex(props.theme().text)}>
                {`${w.id} · ${w.backend} · ${w.modelUsed} · ${w.status}`}
              </text>
              <text fg={rgbaToHex(props.theme().textMuted)}>
                {(w.stdoutTail ?? "").slice(-300)}
              </text>
            </box>
          )}
        </For>
      </box>
      <box paddingLeft={1} marginTop={1}>
        <text fg={rgbaToHex(props.theme().textMuted)}>esc / q to go back</text>
      </box>
    </box>
  );
}
