import { createMemo, Show, type Accessor } from "solid-js";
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
 * Persistent "SWARM" badge rendered only when the active model is
 * swarm/conductor. Mounted into session_prompt_right + home_prompt_right.
 *
 * Layout note: the host Prompt component already wraps right-slot content in
 * `<box flexDirection="row" gap={1} alignItems="center">`, so this component
 * must NOT add another box wrapper — doing so destabilises the prompt-row's
 * flex calculation under Windows Terminal and causes the whole TUI to render
 * into a too-small viewport (prompt drifts to the middle, orphan glyphs leak
 * outside the dirty rect). Render `<text>` directly. Use createMemo so the
 * reactive read is a stable subscription, not a per-render accessor.
 */
export function SwarmModeBadge(props: SwarmModeBadgeProps) {
  const isSwarm = createMemo(() => {
    const m = props.api.model.current();
    return m?.providerID === "swarm" && m?.modelID === "conductor";
  });

  return (
    <Show when={isSwarm()}>
      <text fg={rgbaToHex(props.theme().accent)}>● SWARM</text>
    </Show>
  );
}
