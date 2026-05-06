/**
 * Ambient JSX augmentation for @opentui/solid.
 *
 * Solid's default JSX.IntrinsicElements is HTML/SVG-shaped; opentui adds
 * box, text, group, ascii_font, etc. The runtime renders fine; this just
 * silences the typecheck noise.
 */
import "solid-js";

type AnyProps = Record<string, unknown> & { children?: unknown };

declare module "solid-js" {
  namespace JSX {
    interface IntrinsicElements {
      box: AnyProps;
      text: AnyProps;
      group: AnyProps;
      "ascii-font": AnyProps;
    }
  }
}
