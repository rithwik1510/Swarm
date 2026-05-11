# TUI Bisect Baseline (2026-05-08)

User-reported failures (Windows Terminal, swarm fork at HEAD = 98fd8b57d):

1. **Scroll history does not work.**
   - PageUp does nothing.
   - Ctrl+Alt+B does nothing.
   - Same Windows Terminal, vanilla OpenCode 1.14.39 → PageUp scrolls.

2. **Window does not fill the screen on maximize.**
   - The TUI stays at original size when the user maximizes the Windows Terminal window.
   - Same Windows Terminal, vanilla OpenCode 1.14.39 → fills the maximized window.

3. **Orchestration evidence:** the previous /swarm run with "build me a snake game" did dispatch workers (visible in the screenshot — `Worker w-html-structure: opencode_go auto`) but both attempts failed (auth 401 model-not-supported AND claude executor max_turns). After commits aefcbb5ef (model picker) and 98fd8b57d (--tools "" in planner), the model id and planner-tool issues should be fixed. We have not yet observed a workers-actually-produced-a-patch run end-to-end with a real OpenCode Go worker.

What to verify after the fix in this plan:
- PageUp scrolls chat history when no dialog is open and the prompt has focus.
- Maximize fills the window.
- A real prompt like "create snake/index.html with HTML5 boilerplate" causes ≥1 worker to spawn, succeed, produce a patch, apply to staging, and the merge dialog appears with the real diff.
- All four existing probes (probe-conductor, probe-sse, probe-direct-response, probe-orchestration) plus the two new probes from this plan exit 0.
