import type { Accessor } from "solid-js";
import type { TuiThemeCurrent } from "@opencode-ai/plugin/tui";

export interface SwarmWordmarkProps {
  theme: Accessor<TuiThemeCurrent>;
}

/**
 * Replaces opencode's `home_logo` slot content with the SWARM wordmark.
 * Uses opentui's built-in ascii_font primitive (renderables/ASCIIFont.ts);
 * available font names per @opentui/core: tiny | block | shade | slick |
 * huge | grid | pallet. "block" is closest in weight to opencode's hand-
 * drawn ░▀▄▒ logo.
 */
export function SwarmWordmark(props: SwarmWordmarkProps) {
  return (
    <box flexDirection="column" alignItems="center">
      <ascii_font
        text="swarm"
        font="block"
        color={props.theme().text}
        backgroundColor={props.theme().background}
        selectable={false}
      />
    </box>
  );
}
