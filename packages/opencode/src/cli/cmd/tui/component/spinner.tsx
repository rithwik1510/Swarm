import { Show } from "solid-js"
import { useTheme } from "../context/theme"
import { useKV } from "../context/kv"
import { extend, type JSX } from "@opentui/solid"
import type { RGBA } from "@opentui/core"
import { SpinnerRenderable } from "opentui-spinner"

// Register the <spinner> JSX intrinsic against THIS process's @opentui/solid.
//
// Why we don't use `import "opentui-spinner/solid"` (the package's own side-
// effect registrar): opentui-spinner declares @opentui/solid as a peerDep at
// `^0.1.49`, but the workspace pins `0.2.2`. Bun's resolver, faced with the
// out-of-range peer, places a *second* physical copy of @opentui/solid inside
// `node_modules/opentui-spinner/node_modules/`. Module-scoped state in
// @opentui/solid (the `componentCatalogue` Object that `createElement` reads
// from) is per-copy. So `extend({spinner})` from `opentui-spinner/solid`
// registered the spinner on the NESTED copy, while OpenCode's TUI rendered
// through the ROOT copy — yielding "[Reconciler] Unknown component type:
// spinner" at startup. Importing `extend` here resolves to the same root
// instance that the rest of the TUI uses, so registration always lands in the
// catalogue createElement actually consults.
extend({ spinner: SpinnerRenderable })

const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]

export function Spinner(props: { children?: JSX.Element; color?: RGBA }) {
  const { theme } = useTheme()
  const kv = useKV()
  const color = () => props.color ?? theme.textMuted
  return (
    <Show when={kv.get("animations_enabled", true)} fallback={<text fg={color()}>⋯ {props.children}</text>}>
      <box flexDirection="row" gap={1}>
        <spinner frames={frames} interval={80} color={color()} />
        <Show when={props.children}>
          <text fg={color()}>{props.children}</text>
        </Show>
      </box>
    </Show>
  )
}
