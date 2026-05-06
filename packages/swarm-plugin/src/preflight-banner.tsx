import { Show, type Accessor } from "solid-js";
import type { TuiThemeCurrent } from "@opencode-ai/plugin/tui";
import type { PreflightResult, PreflightOk, PreflightFail } from "@swarm/core";

export interface PreflightBannerProps {
  preflight: Accessor<PreflightResult | null>;
  theme: Accessor<TuiThemeCurrent>;
}

function rgbaToHex(c: TuiThemeCurrent[keyof TuiThemeCurrent]): string {
  if (typeof c === "number") return "#ffffff";
  const r = Math.round((c.r ?? 1) * 255).toString(16).padStart(2, "0");
  const g = Math.round((c.g ?? 1) * 255).toString(16).padStart(2, "0");
  const b = Math.round((c.b ?? 1) * 255).toString(16).padStart(2, "0");
  return `#${r}${g}${b}`;
}

export function PreflightBanner(props: PreflightBannerProps) {
  return (
    <Show when={props.preflight()}>
      {(p: Accessor<PreflightResult>) => (
        <Show
          when={p().ok}
          fallback={
            <box paddingLeft={1} paddingRight={1} marginBottom={1} borderStyle="single">
              <text fg={rgbaToHex(props.theme().error)}>{`⚠ ${(p() as PreflightFail).reason}`}</text>
            </box>
          }
        >
          <box paddingLeft={1} marginBottom={1}>
            <text fg={rgbaToHex(props.theme().textMuted)}>
              {(p() as PreflightOk).resolved.summary}
            </text>
          </box>
        </Show>
      )}
    </Show>
  );
}
