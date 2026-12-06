import type { OutlookItem } from "../application/evidence.js";
import type {
  ExecutionResultData,
  PlannedPhase,
} from "../application/results.js";
import type { OperationEvent } from "../operations/contracts.js";
import { phaseLabels, type PhaseId } from "../operations/contracts.js";
import { LIMITS } from "../operations/limits.js";

export type PhaseStatus =
  | "pending"
  | "running"
  | "passed"
  | "failed"
  | "cancelled"
  | "timeout"
  | "not-run";
export interface PhaseRow {
  id: string;
  label: string;
  status: PhaseStatus;
  /** Epoch ms of the observed phase.started event. */
  startedAt?: number;
  durationMs?: number;
  exitCode?: number | null;
  /** Termination was requested but the child's closure was not observed. */
  uncertain?: boolean;
  /** Present in the forecast before any event was observed. */
  planned: boolean;
}
export interface LogLine {
  phase: string;
  stream: "stdout" | "stderr";
  text: string;
}
export interface LogRing {
  lines: readonly LogLine[];
  bytes: number;
  /** Lines pushed out of the bounded ring. */
  discarded: number;
}
export interface ExecutionView {
  operationId: number;
  runId?: string;
  startedAt: number;
  /** Last observed clock tick; elapsed time is derived from it. */
  now: number;
  phases: readonly PhaseRow[];
  /** Stages that will not be observed at all; never counted as passed. */
  unavailable: readonly OutlookItem[];
  sourcePublished?: { target: string };
  lockCaptured?: boolean;
  retained: readonly { role: string; path: string }[];
  warnings: readonly string[];
  cancelling?: { origin: string; status: string };
  log: LogRing;
  /** "all" or a phase id whose output is shown. */
  logPhase: string;
  /** Lines scrolled up from the newest; 0 follows the live end. */
  logOffset: number;
  result?: ExecutionResultData;
}

export function createExecution(
  operationId: number,
  planned: readonly PlannedPhase[],
  unavailable: readonly OutlookItem[],
  now: number,
): ExecutionView {
  return {
    operationId,
    startedAt: now,
    now,
    phases: planned.map((p) => ({
      id: p.id,
      label: p.label,
      status: "pending",
      planned: true,
    })),
    unavailable,
    retained: [],
    warnings: [],
    log: { lines: [], bytes: 0, discarded: 0 },
    logPhase: "all",
    logOffset: 0,
  };
}

const withRow = (
  view: ExecutionView,
  id: string,
  update: (row: PhaseRow | undefined) => PhaseRow,
): ExecutionView => {
  const index = view.phases.findIndex((p) => p.id === id);
  const phases = [...view.phases];
  if (index < 0) phases.push(update(undefined));
  else phases[index] = update(phases[index]);
  return { ...view, phases };
};

/**
 * Fold one structural event into the view immediately. Output text is not an
 * event here; it arrives through `appendLog` in bounded batches.
 */
export function applyEvent(
  view: ExecutionView,
  event: OperationEvent,
): ExecutionView {
  const at = Date.parse(event.observedAt);
  switch (event.type) {
    case "operation.started":
      return { ...view, runId: event.runId };
    case "phase.started":
      return withRow(view, event.phaseId, (row) => ({
        id: event.phaseId,
        label: event.label,
        status: "running",
        startedAt: at,
        planned: row?.planned ?? false,
      }));
    case "phase.finished":
      return withRow(view, event.phaseId, (row) => ({
        id: event.phaseId,
        label: row?.label ?? phaseLabels[event.phaseId as PhaseId],
        status: event.outcome,
        ...(row?.startedAt !== undefined ? { startedAt: row.startedAt } : {}),
        durationMs: event.durationMs,
        exitCode: event.exitCode,
        ...(event.shutdown ? { uncertain: true } : {}),
        planned: row?.planned ?? false,
      }));
    case "source.published":
      return { ...view, sourcePublished: { target: event.target } };
    case "lock.captured":
      return { ...view, lockCaptured: true };
    case "resource.allocated":
      return view.retained.some((r) => r.path === event.path)
        ? view
        : {
            ...view,
            retained: [
              ...view.retained,
              { role: event.role, path: event.path },
            ],
          };
    case "operation.cancelling":
      return {
        ...view,
        cancelling: { origin: event.origin, status: event.status },
      };
    case "operation.warning":
      return { ...view, warnings: [...view.warnings, event.detail].slice(-20) };
    case "operation.finished":
      return {
        ...view,
        phases: view.phases.map((p) =>
          p.status === "pending" ? { ...p, status: "not-run" as const } : p,
        ),
      };
    default:
      return view;
  }
}

const lineCost = (line: LogLine): number => Buffer.byteLength(line.text) + 16;
/** Append lines, evicting the oldest so the ring stays within its byte budget. */
export function appendLog(
  view: ExecutionView,
  batch: readonly LogLine[],
  budget: number = LIMITS.uiRingBytes,
): ExecutionView {
  if (!batch.length) return view;
  let lines = [...view.log.lines, ...batch];
  let bytes = view.log.bytes + batch.reduce((sum, l) => sum + lineCost(l), 0);
  let discarded = view.log.discarded;
  let drop = 0;
  while (bytes > budget && drop < lines.length - 1) {
    bytes -= lineCost(lines[drop]!);
    drop++;
    discarded++;
  }
  if (drop) lines = lines.slice(drop);
  // A scrolled-back reader keeps their place as new lines arrive.
  const offset = view.logOffset > 0 ? view.logOffset + batch.length : 0;
  return { ...view, log: { lines, bytes, discarded }, logOffset: offset };
}

export const tick = (view: ExecutionView, now: number): ExecutionView =>
  now === view.now ? view : { ...view, now };

/** Close out the view with the engine's settled result. */
export function finishExecution(
  view: ExecutionView,
  result: ExecutionResultData,
): ExecutionView {
  return {
    ...view,
    result,
    ...(result.runId ? { runId: result.runId } : {}),
    phases: view.phases.map((p) =>
      p.status === "pending"
        ? { ...p, status: "not-run" as const }
        : p.status === "running"
          ? {
              ...p,
              status: result.cancelled
                ? ("cancelled" as const)
                : ("failed" as const),
            }
          : p,
    ),
  };
}

export const elapsedMs = (
  view: ExecutionView,
  row: PhaseRow,
): number | undefined =>
  row.durationMs ??
  (row.status === "running" && row.startedAt !== undefined
    ? Math.max(0, view.now - row.startedAt)
    : undefined);

/** Lines for the selected phase, windowed from the live end (or scrolled back). */
export function visibleLog(
  view: ExecutionView,
  rows: number,
): { lines: LogLine[]; above: number; below: number } {
  const all =
    view.logPhase === "all"
      ? view.log.lines
      : view.log.lines.filter((l) => l.phase === view.logPhase);
  const max = Math.max(0, all.length - rows);
  const offset = Math.min(view.logOffset, max);
  const end = all.length - offset;
  const start = Math.max(0, end - rows);
  return { lines: all.slice(start, end), above: start, below: offset };
}
export function scrollLog(view: ExecutionView, delta: number): ExecutionView {
  const count =
    view.logPhase === "all"
      ? view.log.lines.length
      : view.log.lines.filter((l) => l.phase === view.logPhase).length;
  return {
    ...view,
    logOffset: Math.min(Math.max(0, view.logOffset + delta), count),
  };
}
export const followLog = (view: ExecutionView): ExecutionView =>
  view.logOffset === 0 ? view : { ...view, logOffset: 0 };
export const selectLogPhase = (
  view: ExecutionView,
  phase: string,
): ExecutionView =>
  view.logPhase === phase ? view : { ...view, logPhase: phase, logOffset: 0 };

import type { OperationSummary } from "../application/export.js";
/** A bounded, sanitized-on-write summary of what this view observed. */
export function summaryOf(view: ExecutionView): OperationSummary {
  const r = view.result;
  return {
    schemaVersion: 1,
    kind: "operation-summary",
    ...(view.runId ? { runId: view.runId } : {}),
    status: r?.status ?? {
      source: "not-started",
      install: "not-started",
      verification: "not-started",
    },
    cancelled: r?.cancelled ?? false,
    ...(r?.project ? { project: r.project } : {}),
    ...(r?.sourceArtifactId ? { sourceArtifactId: r.sourceArtifactId } : {}),
    ...(r?.installedArtifactId
      ? { installedArtifactId: r.installedArtifactId }
      : {}),
    ...(r?.evidencePath ? { evidencePath: r.evidencePath } : {}),
    ...(r?.error
      ? { error: { code: r.error.code, message: r.error.message } }
      : {}),
    retained: [...(r?.retained ?? view.retained)],
    warnings: [...(r?.warnings ?? view.warnings)],
    phases: view.phases.map((p) => ({
      id: p.id,
      label: p.label,
      status: p.status,
      ...(p.durationMs !== undefined ? { durationMs: p.durationMs } : {}),
      ...(p.exitCode !== undefined ? { exitCode: p.exitCode } : {}),
    })),
    unavailable: view.unavailable.map((u) => ({
      stage: u.stage,
      detail: u.detail,
    })),
    log: {
      lines: view.log.lines.map((l) => `${l.phase} ${l.stream} ${l.text}`),
      discarded: view.log.discarded,
    },
  };
}
