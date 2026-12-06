import type {
  ArtifactOpRequest,
  ArtifactOpResult,
  ArtifactOpReview,
  ArtifactReport,
  DoctorReport,
  FilePreview,
  InventoryReport,
} from "../application/inspection.js";
import type { RunInspection, RunSummary } from "../application/runs.js";
import type { UpgradeReviewView } from "../application/upgrades.js";
import type { SetupPlan } from "../setup/contracts.js";
import { terminalSafe } from "../operations/sanitize.js";
import type { ControlDef } from "./controls.js";
import { clipCells } from "./text.js";

export interface HistoryReport {
  runs: RunSummary[];
  skipped: number;
  truncated: boolean;
}
/** Rows listed for one artifact's files; the detail pane says how many more exist. */
export const FILE_ROWS = 60;

export type Part<T> =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "ready"; value: T }
  | { state: "error"; code: string; message: string };
const idle = { state: "idle" } as const;

/** One read-only service call or one reviewed mutation; exactly one runs at a time. */
export type InspectJob =
  | { kind: "doctor"; plan?: SetupPlan; output?: string }
  | { kind: "inventory"; cache?: string }
  | { kind: "history"; cache?: string }
  | { kind: "run"; id: string; cache?: string }
  | { kind: "artifact"; id: string; cache?: string }
  | { kind: "preview"; id: string; path: string; cache?: string }
  | {
      kind: "upgrade-review";
      project: string;
      target: string;
      keepLocal: string[];
      cache?: string;
    }
  | { kind: "upgrade-apply"; plan: UpgradeReviewView["plan"]; cache?: string }
  | { kind: "review-op"; request: ArtifactOpRequest }
  | { kind: "run-op"; request: ArtifactOpRequest; review: ArtifactOpReview };
export type InspectResult =
  | { kind: "doctor"; report: DoctorReport }
  | { kind: "inventory"; report: InventoryReport }
  | { kind: "history"; report: HistoryReport }
  | { kind: "run"; report: RunInspection }
  | { kind: "artifact"; report: ArtifactReport }
  | { kind: "preview"; preview: FilePreview }
  | { kind: "upgrade-review"; view: UpgradeReviewView }
  | {
      kind: "upgrade-apply";
      result: {
        runId: string;
        project: string;
        backup: string;
        changed: string[];
      };
    }
  | { kind: "review-op"; review: ArtifactOpReview }
  | { kind: "run-op"; result: ArtifactOpResult };

export interface InspectState {
  /** The single request in flight, if any. Late results for any other id are dropped. */
  active?: { requestId: number; job: InspectJob["kind"] };
  doctor: Part<DoctorReport>;
  inventory: Part<InventoryReport>;
  /** Which list the rows show: captured artifacts or recorded operations. */
  view: "cache" | "history";
  history: Part<HistoryReport>;
  /** The inspected run's identity; the record itself is in `run`. */
  selectedRun?: string;
  run: Part<RunInspection>;
  /** The inspected artifact's identity; the record itself is in `artifact`. */
  selected?: string;
  artifact: Part<ArtifactReport>;
  previewPath?: string;
  preview: Part<FilePreview>;
  mode:
    | "browse"
    | "reviewing"
    | "confirm"
    | "running"
    | "result"
    | "upgrade"
    | "upgrading"
    | "upgraded";
  /** The managed-upgrade review being shown; the engine's own review is applied as displayed. */
  upgrade?: {
    project: string;
    target: string;
    keepLocal: string[];
    review: Part<UpgradeReviewView>;
  };
  /** Live progress of an apply: engine-reported, never estimated. */
  progress?: { total: number; completed: string[]; backup?: string };
  stopRequested?: boolean;
  upgradeOutcome?:
    | {
        ok: true;
        runId: string;
        project: string;
        backup: string;
        changed: string[];
      }
    | {
        ok: false;
        code: string;
        message: string;
        completed: string[];
        backup?: string;
        cancelled: boolean;
      };
  op?: ArtifactOpRequest;
  review?: ArtifactOpReview;
  outcome?:
    | { ok: true; result: ArtifactOpResult }
    | { ok: false; code: string; message: string };
}
export const initialInspect = (): InspectState => ({
  doctor: idle,
  inventory: idle,
  view: "cache",
  history: idle,
  run: idle,
  artifact: idle,
  preview: idle,
  mode: "browse",
});

/** Display-safe, bounded text for anything that came from a file, path or error. */
export const safe = (value: string, cells = 200): string =>
  clipCells(terminalSafe(value).text, cells);

export function inspectControls(inspect: InspectState): ControlDef[] {
  const action = (id: string, label: string, enabled = true): ControlDef => ({
    id,
    kind: "action",
    label,
    enabled,
  });
  if (inspect.mode === "reviewing")
    return [action("inspect.cancel", "Cancel review")];
  if (inspect.mode === "running")
    return [action("inspect.wait", "Writing… please wait")];
  if (inspect.mode === "upgrading")
    return [action("up.stop", "Stop at the next safe boundary")];
  if (inspect.mode === "upgraded") return [action("up.done", "Done")];
  if (inspect.mode === "upgrade") {
    const review = inspect.upgrade?.review;
    if (review?.state !== "ready")
      return [
        action("up.back", "Back"),
        ...(review?.state === "loading"
          ? [action("up.wait", "Rebuilding the review…", false)]
          : []),
      ];
    return [
      // Back first, so Enter never applies by accident.
      action("up.back", "Back"),
      action("up.apply", "Apply this review", review.value.canApply),
      ...review.value.rows.map((r) =>
        action(
          `up.file.${r.path}`,
          `  ${r.action === "keep" ? "kept" : r.action} ${safe(r.path, 40)}`,
        ),
      ),
    ];
  }
  if (inspect.mode === "result") return [action("inspect.done", "Done")];
  if (inspect.mode === "confirm")
    return [
      // Back first, so Enter never creates by accident.
      action("inspect.back", "Back"),
      action(
        "inspect.confirm",
        inspect.op?.kind === "export"
          ? "Create new export"
          : "Create new replay",
        !inspect.review?.collision,
      ),
    ];
  const controls: ControlDef[] = [
    action(
      "inspect.diagnose",
      inspect.doctor.state === "ready" ? "Diagnose again" : "Diagnose tools",
    ),
    action(
      "inspect.inventory",
      inspect.inventory.state === "ready"
        ? "Read cache inventory again"
        : "Read cache inventory",
    ),
  ];
  controls.push(
    action(
      "inspect.history",
      inspect.history.state === "ready"
        ? "Read operation history again"
        : "Read operation history",
    ),
  );
  if (inspect.view === "history" && inspect.history.state === "ready")
    for (const r of inspect.history.value.runs)
      controls.push(
        action(
          `run.${r.runId}`,
          `  ${r.runId.slice(0, 8)} ${r.variant} ${r.state}`,
        ),
      );
  if (inspect.view === "cache" && inspect.inventory.state === "ready")
    for (const a of inspect.inventory.value.artifacts)
      controls.push(
        action(
          `artifact.${a.id}`,
          `  ${a.id.slice(0, 12)} ${safe(a.recipe, 24)}`,
        ),
      );
  if (inspect.view === "cache" && inspect.artifact.state === "ready") {
    controls.push(
      {
        id: "inspect.exportPath",
        kind: "path",
        label: "Export to",
        enabled: true,
      },
      action("inspect.export", "  Review export"),
      {
        id: "inspect.replayOutput",
        kind: "path",
        label: "Replay into folder",
        enabled: true,
      },
      {
        id: "inspect.replayName",
        kind: "path",
        label: "Replay folder name",
        enabled: true,
      },
      action("inspect.replay", "  Review replay"),
      {
        id: "inspect.upgradeProject",
        kind: "path",
        label: "Upgrade project at",
        enabled: true,
      },
      action("inspect.upgrade", "  Review upgrade to this artifact"),
    );
    inspect.artifact.value.files
      .slice(0, FILE_ROWS)
      .forEach((file, index) =>
        controls.push(action(`file.${index}`, `    ${safe(file.path, 40)}`)),
      );
  }
  return controls;
}

/** A result for the active request, or the unchanged state when it is not current. */
export function applyInspectResult(
  inspect: InspectState,
  requestId: number,
  result: InspectResult,
): InspectState {
  if (inspect.active?.requestId !== requestId) return inspect;
  const { active: _active, ...rest } = inspect;
  void _active;
  switch (result.kind) {
    case "doctor":
      return { ...rest, doctor: { state: "ready", value: result.report } };
    case "history":
      return {
        ...rest,
        history: { state: "ready", value: result.report },
        ...(rest.selectedRun &&
        !result.report.runs.some((r) => r.runId === rest.selectedRun)
          ? { selectedRun: undefined, run: idle }
          : {}),
      };
    case "run":
      return { ...rest, run: { state: "ready", value: result.report } };
    case "inventory":
      return {
        ...rest,
        inventory: { state: "ready", value: result.report },
        // A new listing invalidates an older selection of an artifact it no longer holds.
        ...(rest.selected &&
        !result.report.artifacts.some((a) => a.id === rest.selected)
          ? { selected: undefined, artifact: idle, preview: idle }
          : {}),
      };
    case "artifact":
      return { ...rest, artifact: { state: "ready", value: result.report } };
    case "preview":
      return { ...rest, preview: { state: "ready", value: result.preview } };
    case "upgrade-review":
      return rest.upgrade
        ? {
            ...rest,
            mode: "upgrade",
            upgrade: {
              ...rest.upgrade,
              keepLocal: result.view.plan.keepLocal,
              review: { state: "ready", value: result.view },
            },
          }
        : rest;
    case "upgrade-apply":
      return {
        ...rest,
        mode: "upgraded",
        stopRequested: false,
        upgradeOutcome: { ok: true, ...result.result },
      };
    case "review-op":
      return { ...rest, mode: "confirm", review: result.review };
    case "run-op":
      return {
        ...rest,
        mode: "result",
        outcome: { ok: true, result: result.result },
      };
  }
}
/** Engine progress for the active apply; ignored for any other request. */
export function applyInspectProgress(
  inspect: InspectState,
  requestId: number,
  progress: { total: number; completed: string[]; backup?: string },
): InspectState {
  if (
    inspect.active?.requestId !== requestId ||
    inspect.active.job !== "upgrade-apply"
  )
    return inspect;
  return { ...inspect, progress };
}
export function applyInspectFailure(
  inspect: InspectState,
  requestId: number,
  code: string,
  message: string,
  details: { completed?: string[]; backup?: string; cancelled?: boolean } = {},
): InspectState {
  if (inspect.active?.requestId !== requestId) return inspect;
  const { active, ...rest } = inspect;
  const error = { state: "error", code, message } as const;
  switch (active.job) {
    case "doctor":
      return { ...rest, doctor: error };
    case "inventory":
      return { ...rest, inventory: error };
    case "history":
      return { ...rest, history: error };
    case "run":
      return { ...rest, run: error };
    case "artifact":
      return { ...rest, artifact: error };
    case "preview":
      return { ...rest, preview: error };
    case "upgrade-review":
      // The previous review stays only when it still describes the project.
      return rest.upgrade
        ? {
            ...rest,
            upgrade: { ...rest.upgrade, review: error },
            mode: "upgrade",
          }
        : { ...rest, mode: "browse", outcome: { ok: false, code, message } };
    case "upgrade-apply":
      return {
        ...rest,
        mode: "upgraded",
        stopRequested: false,
        upgradeOutcome: {
          ok: false,
          code,
          message,
          completed: details.completed ?? rest.progress?.completed ?? [],
          ...((details.backup ?? rest.progress?.backup)
            ? { backup: details.backup ?? rest.progress?.backup }
            : {}),
          cancelled: Boolean(details.cancelled),
        },
      };
    case "review-op":
      // Back to browsing with the reason shown; nothing was written.
      return { ...rest, mode: "browse", outcome: { ok: false, code, message } };
    case "run-op":
      return { ...rest, mode: "result", outcome: { ok: false, code, message } };
  }
}
