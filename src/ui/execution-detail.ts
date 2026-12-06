import { visibleLog, type PhaseRow } from "./execution.js";
import { focusedControl, type UiState } from "./state.js";
import { clipCells } from "./text.js";

const seconds = (ms: number): string =>
  ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
export const clock = (ms: number): string => {
  const total = Math.floor(ms / 1000);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
};
export function phaseValue(row: PhaseRow, now: number): string {
  const elapsed =
    row.durationMs ??
    (row.status === "running" && row.startedAt !== undefined
      ? Math.max(0, now - row.startedAt)
      : undefined);
  const label =
    row.status === "not-run"
      ? "not run"
      : row.status === "timeout"
        ? "timed out"
        : row.status;
  return `${label}${elapsed !== undefined ? ` ${seconds(elapsed)}` : ""}${row.uncertain ? " (closure not observed)" : ""}`;
}

const SOURCE = {
  published: "ready (manifest written last)",
  failed: "not ready",
  "not-started": "not started",
} as const;
const INSTALL = {
  completed: "completed",
  failed: "failed",
  "not-requested": "not requested",
  "not-started": "not started",
} as const;
const VERIFY = {
  passed: "passed",
  failed: "failed",
  incomplete: "incomplete (some stages unavailable)",
  "not-requested": "not requested",
  "not-started": "not started",
} as const;

/**
 * Text for the right pane while a run is attached or finished. Every status
 * comes from observed events and the engine's settled result; nothing is
 * inferred, and unavailable stages are never shown as passed.
 */
export function executionLines(
  state: UiState,
  budget: number,
): { about: string[]; status: string[]; tail?: boolean } {
  const view = state.execution;
  if (!view) return { about: [], status: [] };
  const op = state.operation;
  const result = view.result;
  const running = op.kind === "running" || op.kind === "cancelling";
  const status: string[] = [];
  const elapsed = clock((running ? view.now : view.now) - view.startedAt);
  if (op.kind === "cancelling")
    status.push(
      `Cancelling… waiting for work to stop (${view.cancelling?.status ?? "requested"}). Ctrl+C again terminates immediately.`,
    );
  else if (running) {
    const active = view.phases.find((p) => p.status === "running");
    status.push(
      `Running ${active ? active.label : "…"} · elapsed ${elapsed}. Ctrl+C cancels.`,
    );
  }
  if (view.unavailable.length)
    status.push(
      `Will not be verified: ${view.unavailable.map((u) => u.stage).join(", ")}.`,
    );
  for (const warning of view.warnings.slice(-2))
    status.push(`Note: ${warning}`);
  const exported = state.exportStatus;
  if (exported.state === "saving") status.push("Exporting summary…");
  else if (exported.state === "saved")
    status.push(`Summary saved to ${exported.message ?? "the chosen path"}.`);
  else if (exported.state === "error")
    status.push(`Summary not saved: ${exported.message ?? "unknown error"}.`);

  const focus = focusedControl(state)?.id ?? "";
  const showResult =
    op.kind === "terminal-result" && result && !focus.startsWith("phase.");
  if (showResult && result) {
    const about = [
      `Source: ${SOURCE[result.status.source]}`,
      `Install: ${INSTALL[result.status.install]}`,
      `Verification: ${VERIFY[result.status.verification]}`,
      ...(result.error
        ? [`Error ${result.error.code}: ${result.error.message}`]
        : []),
      ...(result.project ? [`Project: ${result.project}`] : []),
      ...(result.sourceArtifactId
        ? [
            `Artifacts: source ${result.sourceArtifactId.slice(0, 12)}${result.installedArtifactId ? `, installed ${result.installedArtifactId.slice(0, 12)}` : ""}`,
          ]
        : []),
      ...(result.evidencePath ? [`Evidence: ${result.evidencePath}`] : []),
      ...(result.runId ? [`Run: ${result.runId}`] : []),
      ...(result.retained.length
        ? [
            `Kept for inspection: ${result.retained.map((r) => `${r.role} ${r.path}`).join("; ")}`,
          ]
        : []),
      ...(result.cancelled && result.status.source === "published"
        ? ["Cancelled. The published source was preserved."]
        : []),
      ...(result.commands.length
        ? ["Next:", ...result.commands.map((c) => `  ${c}`)]
        : []),
      ...(view.unavailable.length
        ? [
            `Not verified here: ${view.unavailable.map((u) => `${u.stage} (${u.status})`).join(", ")}. A passing run does not cover them.`,
          ]
        : []),
      ...(result.auditGap
        ? [
            "The terminal record could not be completed; the outcome above is what the engine reported.",
          ]
        : []),
    ];
    const verdict =
      op.kind === "terminal-result" && op.outcome === "success"
        ? "✓ Finished."
        : op.kind === "terminal-result" && op.outcome === "cancelled"
          ? "· Cancelled."
          : "✗ Did not complete.";
    return { about, status: [verdict, ...status] };
  }
  // The log for the selected phase, from the live end unless scrolled back.
  const rows = Math.max(1, budget - Math.min(status.length, 4));
  const window = visibleLog(view, rows);
  const about = window.lines.map(
    (l) => (l.stream === "stderr" ? "! " : "") + clipCells(l.text, 200),
  );
  if (window.below > 0) about.push(`↓ ${window.below} newer (f follows)`);
  if (window.above > 0) about.unshift(`↑ ${window.above} older`);
  if (!about.length)
    about.push(running ? "No output yet." : "No output for this phase.");
  if (view.log.discarded)
    status.push(`${view.log.discarded} older lines left the bounded view.`);
  return { about, status, tail: true };
}
