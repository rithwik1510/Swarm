import { createSignal, type Accessor } from "solid-js";
import type { TuiThemeCurrent } from "@opencode-ai/plugin/tui";

export interface TaskInputProps {
  theme: Accessor<TuiThemeCurrent>;
  initial?: string;
  onSubmit: (task: string) => void;
  onCancel: () => void;
}

function rgbaToHex(c: TuiThemeCurrent[keyof TuiThemeCurrent]): string {
  if (typeof c === "number") return "#ffffff";
  const r = Math.round((c.r ?? 1) * 255).toString(16).padStart(2, "0");
  const g = Math.round((c.g ?? 1) * 255).toString(16).padStart(2, "0");
  const b = Math.round((c.b ?? 1) * 255).toString(16).padStart(2, "0");
  return `#${r}${g}${b}`;
}

export function TaskInput(props: TaskInputProps) {
  const [text, setText] = createSignal(props.initial ?? "");

  // Expose keybind hook for v0.
  function handleKey(name: string, ch?: string): void {
    if (name === "enter") {
      const t = text().trim();
      if (t.length > 0) props.onSubmit(t);
    } else if (name === "esc") {
      props.onCancel();
    } else if (name === "backspace") {
      setText((s) => s.slice(0, -1));
    } else if (ch && ch.length === 1 && ch.charCodeAt(0) >= 0x20) {
      setText((s) => s + ch);
    }
  }
  (globalThis as unknown as Record<string, unknown>).__swarmTaskInputKey = handleKey;

  return (
    <box flexDirection="column" width="100%" height="100%">
      <box paddingLeft={1} paddingRight={1} marginBottom={1}>
        <text fg={rgbaToHex(props.theme().accent)}>[Swarm] What should the swarm work on?</text>
      </box>
      <box paddingLeft={1} paddingRight={1} borderStyle="single" marginBottom={1}>
        <text fg={rgbaToHex(props.theme().text)}>{text() || " "}</text>
      </box>
      <box paddingLeft={1}>
        <text fg={rgbaToHex(props.theme().textMuted)}>enter to start · esc to cancel</text>
      </box>
    </box>
  );
}
