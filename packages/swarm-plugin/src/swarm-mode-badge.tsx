import { Show, type Accessor } from "solid-js";
import type { TuiPluginApi, TuiThemeCurrent } from "@opencode-ai/plugin/tui";

export interface SwarmModeBadgeProps {
  api: TuiPluginApi;
  theme: Accessor<TuiThemeCurrent>;
}

function rgbaToHex(c: TuiThemeCurrent[keyof TuiThemeCurrent]): string {
  if (typeof c === "number") return "#ffffff";
  const r = Math.round((c.r ?? 1) * 255).toString(16).padStart(2, "0");
  const g = Math.round((c.g ?? 1) * 255).toString(16).padStart(2, "0");
  const b = Math.round((c.b ?? 1) * 255).toString(16).padStart(2, "0");
  return `#${r}${g}${b}`;
}

/**
 * A persistent "SWARM" badge that renders only when the active model is
 * swarm/conductor. Mounted in the session_prompt_right slot so users have a
 * stable visual confirmation that swarm mode is on, beyond the toast that
 * fades. Recommended placement per user feedback: visible alongside the model
 * picker so it's obvious without hunting.
 */
export function SwarmModeBadge(props: SwarmModeBadgeProps) {
  const isSwarm = () => {
    const m = props.api.model.current();
    return m?.providerID === "swarm" && m?.modelID === "conductor";
  };

  return (
    <Show when={isSwarm()}>
      <box paddingLeft={1} paddingRight={1}>
        <text fg={rgbaToHex(props.theme().accent)}>● SWARM</text>
      </box>
    </Show>
  );
}
