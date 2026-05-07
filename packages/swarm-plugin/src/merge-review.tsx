import { For, Show, createSignal, createResource, type Accessor } from "solid-js";
import { useKeyboard } from "@opentui/solid";
import type { TuiThemeCurrent } from "@opencode-ai/plugin/tui";
import { stagingDiff, mergeStagingIntoBranch, GitApplyMutex } from "@swarm/core";

export interface MergeReviewProps {
  repoRoot: Accessor<string>;
  stagingBranch: Accessor<string>;
  baseBranch: Accessor<string>;
  theme: Accessor<TuiThemeCurrent>;
  onResolved: (outcome: "approved" | "rejected" | "conflict", reason?: string) => void;
}

function rgbaToHex(c: TuiThemeCurrent[keyof TuiThemeCurrent]): string {
  if (typeof c === "number") return "#ffffff";
  const r = Math.round((c.r ?? 1) * 255).toString(16).padStart(2, "0");
  const g = Math.round((c.g ?? 1) * 255).toString(16).padStart(2, "0");
  const b = Math.round((c.b ?? 1) * 255).toString(16).padStart(2, "0");
  return `#${r}${g}${b}`;
}

export function MergeReview(props: MergeReviewProps) {
  const mutex = new GitApplyMutex();
  const [diff] = createResource(async () => {
    return stagingDiff({
      repoRoot: props.repoRoot(),
      baseBranch: props.baseBranch(),
      stagingBranch: props.stagingBranch(),
      mutex
    });
  });
  const [busy, setBusy] = createSignal(false);

  async function approve() {
    setBusy(true);
    const result = await mergeStagingIntoBranch({
      repoRoot: props.repoRoot(),
      baseBranch: props.baseBranch(),
      stagingBranch: props.stagingBranch(),
      mutex
    });
    setBusy(false);
    if (result.merged) props.onResolved("approved");
    else props.onResolved("conflict", result.reason);
  }

  function reject() {
    props.onResolved("rejected");
  }

  useKeyboard((evt) => {
    if (busy()) return;
    if (evt.name === "a") {
      evt.preventDefault();
      evt.stopPropagation();
      void approve();
    } else if (evt.name === "r") {
      evt.preventDefault();
      evt.stopPropagation();
      reject();
    }
  });

  function lineFg(line: string): string {
    const t = props.theme();
    if (line.startsWith("+") && !line.startsWith("+++")) return rgbaToHex(t.diffAdded);
    if (line.startsWith("-") && !line.startsWith("---")) return rgbaToHex(t.diffRemoved);
    if (line.startsWith("@@")) return rgbaToHex(t.diffHunkHeader);
    return rgbaToHex(t.text);
  }

  return (
    <box flexDirection="column" width="100%" height="100%">
      <box paddingLeft={1} paddingRight={1} marginBottom={1}>
        <text fg={rgbaToHex(props.theme().accent)}>[Swarm] Review proposed merge</text>
      </box>
      <box flexDirection="column" flexGrow={1} paddingLeft={1} paddingRight={1} borderStyle="single">
        <Show when={!diff.loading} fallback={<text fg={rgbaToHex(props.theme().textMuted)}>Loading diff…</text>}>
          <For each={(diff() ?? "").split(/\r?\n/)}>{(line) => <text fg={lineFg(line)}>{line}</text>}</For>
        </Show>
      </box>
      <box flexDirection="row" gap={2} paddingLeft={1} paddingRight={1} marginTop={1}>
        <text fg={busy() ? rgbaToHex(props.theme().textMuted) : rgbaToHex(props.theme().success)}>[a] approve & merge</text>
        <text fg={busy() ? rgbaToHex(props.theme().textMuted) : rgbaToHex(props.theme().error)}>[r] reject</text>
      </box>
    </box>
  );
}
