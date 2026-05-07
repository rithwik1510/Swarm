import { For, Show, createSignal, createMemo, type Accessor } from "solid-js";
import { useKeyboard } from "@opentui/solid";
import type { TuiThemeCurrent } from "@opencode-ai/plugin/tui";
import type { Session, SwarmStore } from "@swarm/core";

export interface PickerEntry {
  /** "" for the "new session" sentinel row. */
  id: string;
  label: string;
  detail: string;
}

export interface ProjectPickerProps {
  store: Accessor<SwarmStore | null>;
  theme: Accessor<TuiThemeCurrent>;
  onSelect: (entry: PickerEntry) => void;
}

function rgbaToHex(c: TuiThemeCurrent[keyof TuiThemeCurrent]): string {
  if (typeof c === "number") return "#ffffff";
  const r = Math.round((c.r ?? 1) * 255).toString(16).padStart(2, "0");
  const g = Math.round((c.g ?? 1) * 255).toString(16).padStart(2, "0");
  const b = Math.round((c.b ?? 1) * 255).toString(16).padStart(2, "0");
  return `#${r}${g}${b}`;
}

function formatTs(ms: number): string {
  return new Date(ms).toLocaleString();
}

export function ProjectPicker(props: ProjectPickerProps) {
  const [entries, setEntries] = createSignal<PickerEntry[]>([]);
  const [cursor, setCursor] = createSignal(0);

  // Load on mount + every store change.
  createMemo(() => {
    const s = props.store();
    if (!s) return;
    void s.recentSessions(50).then((rows: Session[]) => {
      const list: PickerEntry[] = [
        { id: "", label: "+ New session", detail: "" },
        ...rows.map((row) => ({
          id: row.id,
          label: `${row.projectName} · "${row.userTask}"`,
          detail: `${formatTs(row.startedAt)} · $${row.totalCostUsd.toFixed(2)}`
        }))
      ];
      setEntries(list);
    });
  });

  useKeyboard((evt) => {
    if (evt.name === "down" || (evt.name === "j" && !evt.ctrl && !evt.meta)) {
      evt.preventDefault();
      evt.stopPropagation();
      setCursor((c) => Math.min(entries().length - 1, c + 1));
    } else if (evt.name === "up" || (evt.name === "k" && !evt.ctrl && !evt.meta)) {
      evt.preventDefault();
      evt.stopPropagation();
      setCursor((c) => Math.max(0, c - 1));
    } else if (evt.name === "return" || evt.name === "enter") {
      evt.preventDefault();
      evt.stopPropagation();
      const e = entries()[cursor()];
      if (e) props.onSelect(e);
    }
  });

  return (
    <box flexDirection="column" width="100%" height="100%">
      <box paddingLeft={1} paddingRight={1} marginBottom={1}>
        <text fg={rgbaToHex(props.theme().accent)}>[Swarm] Sessions</text>
      </box>
      <Show when={entries().length === 1}>
        <box paddingLeft={1}><text fg={rgbaToHex(props.theme().textMuted)}>No past sessions yet.</text></box>
      </Show>
      <For each={entries()}>
        {(entry, i) => {
          const isActive = createMemo(() => i() === cursor());
          return (
            <box flexDirection="row" paddingLeft={1} paddingRight={1} gap={1}>
              <text fg={isActive() ? rgbaToHex(props.theme().accent) : rgbaToHex(props.theme().text)}>
                {isActive() ? "▸" : " "}
              </text>
              <text fg={isActive() ? rgbaToHex(props.theme().accent) : rgbaToHex(props.theme().text)}>{entry.label}</text>
              <text fg={rgbaToHex(props.theme().textMuted)}>{entry.detail}</text>
            </box>
          );
        }}
      </For>
      <box paddingLeft={1} marginTop={1}>
        <text fg={rgbaToHex(props.theme().textMuted)}>↑/↓ navigate · enter select</text>
      </box>
    </box>
  );
}
