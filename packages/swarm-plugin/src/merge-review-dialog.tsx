import { createResource } from "solid-js";
import type { TuiPluginApi } from "@opencode-ai/plugin/tui";
import { stagingDiff, mergeStagingIntoBranch, GitApplyMutex } from "@swarm/core";
import type { PendingMerge } from "./session.ts";

export interface ShowMergeReviewArgs {
  api: TuiPluginApi;
  pending: PendingMerge;
  onResolved: () => void;
}

/**
 * Pop a DialogConfirm asking the user to approve the staged merge. On approve,
 * runs mergeStagingIntoBranch and toasts success/conflict/error.
 *
 * Uses OpenCode's native dialog stack — same surface as install-plugin and
 * other system dialogs. Reusing existing UI primitives keeps the visual
 * polish consistent with the rest of OpenCode.
 */
export function showMergeReview(args: ShowMergeReviewArgs): void {
  const { api, pending, onResolved } = args;
  const mutex = new GitApplyMutex();

  // Wrap stagingDiff in a try/catch — if the staging branch never had any
  // commits (e.g. an empty-plan session that somehow still triggered a merge
  // review) the git command will error and the resource never resolves,
  // leaving the dialog stuck on "Loading staging diff…" and blocking input.
  const [diff] = createResource(async () => {
    try {
      const d = await stagingDiff({
        repoRoot: pending.repoRoot,
        baseBranch: pending.baseBranch,
        stagingBranch: pending.stagingBranch,
        mutex
      });
      return d ?? "";
    } catch (err) {
      return `(no staging diff available: ${(err as Error).message})`;
    }
  });

  // Fallback timeout: if the resource has not resolved within 5s, auto-resolve
  // the merge review and toast a hint. This is belt-and-suspenders so a stuck
  // dialog can never freeze the chat input.
  const safetyTimeout = setTimeout(() => {
    if (!diff.loading) return;
    api.ui.dialog.clear();
    api.ui.toast({ variant: "warning", message: "Swarm merge review timed out (no diff). Skipping." });
    onResolved();
  }, 5_000);

  api.ui.dialog.replace(
    () =>
      api.ui.DialogConfirm({
        title: "Approve swarm merge?",
        message: (() => {
          const d = diff();
          if (d === undefined) return "Loading staging diff...";
          if (d.trim().length === 0) return "(no changes in staging — nothing to merge)";
          // Cap shown diff at ~40 lines for the dialog. Full diff is in the
          // chat history above (it streamed through the conductor's output).
          const lines = d.split("\n").slice(0, 40);
          return lines.join("\n") + (d.split("\n").length > 40 ? "\n... (truncated; see full diff in chat)" : "");
        })(),
        async onConfirm() {
          clearTimeout(safetyTimeout);
          api.ui.dialog.clear();
          const result = await mergeStagingIntoBranch({
            repoRoot: pending.repoRoot,
            baseBranch: pending.baseBranch,
            stagingBranch: pending.stagingBranch,
            mutex
          });
          if (result.merged) {
            api.ui.toast({ variant: "success", message: "Swarm changes merged into branch." });
          } else {
            api.ui.toast({ variant: "error", message: `Merge conflict: ${result.reason}` });
          }
          onResolved();
        },
        onCancel() {
          clearTimeout(safetyTimeout);
          api.ui.dialog.clear();
          api.ui.toast({ variant: "info", message: "Swarm merge rejected. Staging branch preserved." });
          onResolved();
        }
      })
  );
}
