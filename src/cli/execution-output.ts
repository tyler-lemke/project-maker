import type { ExecutionResultData } from "../application/results.js";

export interface ExecutionPrint {
  stdout: string[];
  stderr: string[];
  exitCode: number;
}
const SOURCE = {
  published: "ready",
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
 * Plain scrollback after the interface closes: independent source, install and
 * verification statuses, what was kept, and the next commands. Exit codes
 * follow the existing conventions: 0, 130 for cancellation, else the error's.
 */
export function formatExecution(
  status: "success" | "failed" | "cancelled",
  result: ExecutionResultData,
): ExecutionPrint {
  const lines = [
    `Source: ${SOURCE[result.status.source]}`,
    `Install: ${INSTALL[result.status.install]}`,
    `Verification: ${VERIFY[result.status.verification]}`,
    ...(result.project ? [`Project: ${result.project}`] : []),
    ...(result.sourceArtifactId
      ? [`Source artifact: ${result.sourceArtifactId}`]
      : []),
    ...(result.installedArtifactId
      ? [`Installed artifact: ${result.installedArtifactId}`]
      : []),
    ...(result.evidencePath ? [`Evidence: ${result.evidencePath}`] : []),
    ...(result.runId ? [`Run record: ${result.runId}`] : []),
    ...result.retained.map((r) => `Kept: ${r.role} ${r.path}`),
    ...result.warnings.map((w) => `Note: ${w}`),
  ];
  const next = result.commands.length
    ? ["", "Next:", ...result.commands.map((c) => `  ${c}`)]
    : [];
  if (status === "success")
    return {
      stdout: [`✓ Created ${result.project ?? "project"}`, ...lines, ...next],
      stderr: [],
      exitCode: 0,
    };
  return {
    stdout: [...lines, ...next],
    stderr: [
      status === "cancelled"
        ? "Cancelled."
        : `Error: ${result.error?.message ?? "The operation did not complete."}`,
      ...(result.error && status !== "cancelled"
        ? [`(${result.error.code})`]
        : []),
    ],
    exitCode: status === "cancelled" ? 130 : (result.error?.exitCode ?? 1),
  };
}
