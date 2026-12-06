import {
  alternativesFor as defaultAlternativesFor,
  type AlternativesResult,
} from "../application/alternatives.js";
import type { EvidenceAssessment } from "../application/evidence.js";
import type { ResolvedReview } from "../application/review.js";
import { verificationOutlook } from "../application/evidence.js";
import type { OperationSummary } from "../application/export.js";
import {
  plannedPhases,
  type ExecutionResultData,
} from "../application/results.js";
import type { OperationEvent } from "../operations/contracts.js";
import {
  appendLog,
  applyEvent,
  createExecution,
  finishExecution,
  followLog,
  scrollLog,
  selectLogPhase,
  summaryOf,
  tick,
  type ExecutionView,
  type LogLine,
} from "./execution.js";
import { executionProblem, toggleFeature } from "../application/guidance.js";
import { recipeIds } from "../application/recipes.js";
import {
  clearInput as clearLoaded,
  movePolicy,
  removePolicy,
  type InputKind,
  type LoadResult,
} from "../application/inputs.js";
import { editDraft, type IntentDraft } from "../application/intent.js";
import {
  previewDraft,
  type PreviewResult,
  type PreviewValid,
} from "../application/preview.js";
import {
  applyInspectFailure,
  applyInspectProgress,
  applyInspectResult,
  initialInspect,
  type InspectJob,
  type Part,
  type InspectResult,
  type InspectState,
} from "./inspect.js";
import type { ArtifactOpRequest } from "../application/inspection.js";
import type { Catalog } from "../domain/catalog.js";
import { requirementsSchema } from "../domain/intent.js";
import type { Recommendation } from "../domain/recommend.js";
import {
  chooseEdit,
  choicesFor,
  controlsFor as controlsForScreen,
  currentChoice,
  editorFor,
  inputKinds,
  type ControlDef,
  type ControlKind,
  type ScreenId,
} from "./controls.js";
import { changeField, type FieldKey } from "./fields.js";
import { ensureVisible, selectLayout, type Viewport } from "./layout.js";
import type { TerminalMode } from "./terminal.js";

export type { ControlDef, ControlKind, ScreenId } from "./controls.js";
export const screenIds = [
  "shape",
  "advanced",
  "setup",
  "compare",
  "recipe",
  "inspect",
  "review",
] as const;
/** Screens reached by cycling; `review` is entered deliberately. */
export const topLevelScreens: readonly ScreenId[] = screenIds.slice(0, 6);

/** What the screen shows: a recommendation, or a failure with the last good one marked stale. */
export type UiPreview =
  | {
      status: "valid";
      revision: number;
      recommendation: Recommendation;
      qualityFloor?: {
        requested: number;
        effective: number;
        reasons: string[];
      };
      detail?: PreviewValid;
    }
  | {
      status: "invalid";
      revision: number;
      code: string;
      message: string;
      fields: string[];
      stale?: Recommendation;
    };
export function toUiPreview(
  result: PreviewResult,
  previous?: UiPreview,
): UiPreview {
  if (result.status === "valid")
    return {
      status: "valid",
      revision: result.inputRevision,
      recommendation: result.recommendation,
      ...(result.qualityFloor ? { qualityFloor: result.qualityFloor } : {}),
      detail: result,
    };
  const stale =
    previous?.status === "valid" ? previous.recommendation : previous?.stale;
  return {
    status: "invalid",
    revision: result.inputRevision,
    code: result.code,
    message: result.message,
    fields: result.fields,
    ...(stale ? { stale } : {}),
  };
}

export interface Editor {
  control: string;
  buffer: string;
  /** The last committed text; Escape restores it. */
  original: string;
  error?: string;
}
export type Outcome =
  | {
      kind: "submit";
      draft: IntentDraft;
      /** The exact plan and review the person saw; absent only in legacy profile-only mode. */
      resolved?: ResolvedReview;
    }
  | {
      /** The run happened inside the interface; this is its settled result. */
      kind: "executed";
      draft: IntentDraft;
      status: "success" | "failed" | "cancelled";
      result: ExecutionResultData;
    }
  | { kind: "cancel" };
export interface SaveStatus {
  state: "idle" | "saving" | "saved" | "error";
  message?: string;
  requestId?: number;
}
export type OperationState =
  | { kind: "idle" }
  | { kind: "resolving"; requestId: number; revision: number }
  | { kind: "resolve-failed"; requestId: number; code: string; message: string }
  | {
      kind: "resolved-review";
      requestId: number;
      revision: number;
      planId: string;
    }
  | { kind: "running"; operationId: number }
  | { kind: "cancelling"; operationId: number }
  | {
      kind: "terminal-result";
      operationId: number;
      outcome: "success" | "failed" | "cancelled";
    };
export type LoadTarget = InputKind;
export interface LoadStatus {
  state: "loading" | "loaded" | "error";
  /** Bounded, display-safe text; never file contents. */
  message?: string;
  requestId?: number;
  /** The draft revision the load was started against. */
  revision?: number;
}
export type EvidenceView =
  | { state: "idle" }
  | { state: "reading"; requestId: number; revision: number }
  | { state: "ready"; revision: number; assessment: EvidenceAssessment }
  | { state: "error"; message: string };
export type Effect = { id: number } & (
  | { type: "inspect"; requestId: number; job: InspectJob }
  | { type: "cancel-inspect"; requestId: number }
  /** Ask the running upgrade to stop at its next safe file boundary. */
  | { type: "cancel-upgrade"; requestId: number }
  | { type: "read-evidence"; requestId: number; draft: IntentDraft }
  | { type: "finish"; outcome: Outcome }
  | {
      type: "resolve";
      requestId: number;
      revision: number;
      draft: IntentDraft;
      /** Bypass the metadata TTL; never promotes anything. */
      refresh: boolean;
    }
  | {
      type: "save-plan";
      requestId: number;
      plan: ResolvedReview["plan"];
      path: string;
    }
  | { type: "cancel-resolve"; requestId: number }
  | {
      type: "execute";
      operationId: number;
      plan: ResolvedReview["plan"];
      review: ResolvedReview["review"];
      draft: IntentDraft;
    }
  | {
      type: "export-summary";
      requestId: number;
      path: string;
      summary: OperationSummary;
    }
  | { type: "cancel-execute"; operationId: number }
  | {
      type: "load";
      requestId: number;
      kind: LoadTarget;
      path: string;
      draft: IntentDraft;
    }
);

export interface UiState {
  available: readonly ScreenId[];
  draft: IntentDraft;
  /** The catalog to restore when a loaded one is cleared. */
  baseCatalog: Catalog;
  preview: UiPreview;
  /** Shared, pure comparison for the current draft; recomputed on every commit. */
  alternatives: AlternativesResult;
  /** The recipe shown on the Recipe screen; defaults to the current recommendation. */
  recipeId?: string;
  evidence: EvidenceView;
  screen: ScreenId;
  /** Screens to return to with Back; the root has none. */
  history: readonly ScreenId[];
  /** Stable focused control per screen, restored by Back. */
  focus: Partial<Record<ScreenId, string>>;
  scroll: Partial<Record<ScreenId, number>>;
  editor?: Editor;
  /** Typed paths for explicit loads. Typing a path never reads anything. */
  inputPaths: Partial<Record<string, string>>;
  inputStatus: Partial<Record<LoadTarget, LoadStatus>>;
  viewport: Viewport;
  terminal: TerminalMode;
  /** The visible reason an action was rejected. */
  notice?: string;
  operation: OperationState;
  /** True when Create must come from an explicitly resolved, reviewed plan. */
  resolution: boolean;
  /** The immutable plan and review shown on the review screen. */
  resolved?: ResolvedReview;
  /** The latest few resolution progress lines; bounded and display-safe. */
  resolveProgress: readonly string[];
  save: SaveStatus;
  /** Run Create inside the interface, attached to the coordinator. */
  inlineExecution: boolean;
  /** Observed progress of the running or finished operation. */
  execution?: ExecutionView;
  exportStatus: SaveStatus;
  /** Read-only diagnostics, cache and artifact views; each call is explicit. */
  inspect: InspectState;
  /** Last observed clock tick (epoch ms), supplied by the controller. */
  clock: number;
  /** Requested effects; the controller runs each id once and acknowledges it. */
  effects: readonly Effect[];
  nextId: number;
  outcome?: Outcome;
}

export type Action =
  | { type: "key"; key: KeyInput }
  | { type: "inspect-done"; requestId: number; result: InspectResult }
  | {
      type: "inspect-failed";
      requestId: number;
      code: string;
      message: string;
      details?: { completed?: string[]; backup?: string; cancelled?: boolean };
    }
  | {
      type: "inspect-progress";
      requestId: number;
      progress: { total: number; completed: string[]; backup?: string };
    }
  | { type: "focus"; direction: 1 | -1 }
  | { type: "focus-to"; control: string }
  | { type: "adjust"; direction: -1 | 1; extreme?: "min" | "max" }
  | { type: "toggle" }
  | { type: "reset-field" }
  | { type: "remove-item" }
  | { type: "type"; text: string }
  | { type: "erase" }
  | { type: "clear-editor" }
  | { type: "enter" }
  | { type: "escape" }
  | { type: "preview" }
  | { type: "navigate"; screen: ScreenId }
  | { type: "cycle-screen"; direction: 1 | -1 }
  | { type: "cancel"; source: "q" | "ctrl-c" }
  | { type: "resize"; viewport: Viewport }
  | { type: "terminal"; mode: TerminalMode }
  | { type: "ack"; ids: readonly number[] }
  | {
      type: "evidence-done";
      requestId: number;
      assessment: EvidenceAssessment;
    }
  | { type: "evidence-failed"; requestId: number; message: string }
  | {
      type: "load-done";
      requestId: number;
      kind: LoadTarget;
      result: LoadResult;
    }
  | {
      type: "load-failed";
      requestId: number;
      kind: LoadTarget;
      message: string;
    }
  | { type: "resolve-start"; refresh?: boolean }
  | {
      type: "resolve-done";
      requestId: number;
      revision: number;
      planId: string;
      review?: ResolvedReview;
    }
  | { type: "resolve-progress"; requestId: number; message: string }
  | { type: "save-done"; requestId: number; path: string }
  | { type: "save-failed"; requestId: number; message: string }
  | { type: "resolve-failed"; requestId: number; code: string; message: string }
  | { type: "resolve-dismiss" }
  | { type: "execute-start"; now?: number }
  | { type: "exec-event"; operationId: number; event: OperationEvent }
  | { type: "exec-log"; operationId: number; lines: readonly LogLine[] }
  | { type: "exec-tick"; now: number }
  | { type: "scroll-log"; pages: number }
  | { type: "follow-log" }
  | { type: "export-done"; requestId: number; path: string }
  | { type: "export-failed"; requestId: number; message: string }
  | {
      type: "execute-finished";
      operationId: number;
      outcome: "success" | "failed" | "cancelled";
      result?: ExecutionResultData;
    };

export function controlsFor(
  screen: ScreenId,
  state?: Pick<UiState, "preview" | "draft"> &
    Partial<
      Pick<
        UiState,
        "alternatives" | "resolution" | "operation" | "execution" | "inspect"
      >
    >,
): ControlDef[] {
  if (!state) throw new Error("controlsFor needs the current state");
  return controlsForScreen(screen, state);
}
const enabledControls = (state: UiState): ControlDef[] =>
  controlsFor(state.screen, state).filter((c) => c.enabled);
export function focusedControl(state: UiState): ControlDef | undefined {
  const controls = controlsFor(state.screen, state);
  const id = state.focus[state.screen];
  return (
    controls.find((c) => c.id === id && c.enabled) ?? enabledControls(state)[0]
  );
}

export interface Dependencies {
  /** Pure view of a committed draft; `previous` lets it label a stale recommendation. */
  previewFor: (draft: IntentDraft, previous?: UiPreview) => UiPreview;
  /** Pure comparison; defaults to the shared service. */
  alternativesFor?: (draft: IntentDraft) => AlternativesResult;
}
/** The standard pure preview, adapted for display. */
export const defaultPreviewFor: Dependencies["previewFor"] = (
  draft,
  previous,
) => toUiPreview(previewDraft(draft), previous);
export interface InitialOptions {
  draft: IntentDraft;
  viewport: Viewport;
  terminal: TerminalMode;
  available?: readonly ScreenId[];
  previewFor: Dependencies["previewFor"];
  alternativesFor?: Dependencies["alternativesFor"];
  /** Require an explicit resolution and exact review before Create. */
  resolution?: boolean;
  /** Execute Create inside the interface instead of handing the plan back. */
  inlineExecution?: boolean;
  clock?: number;
}
export function createInitialState(options: InitialOptions): UiState {
  const base: UiState = {
    available: options.available ?? ["shape"],
    draft: options.draft,
    baseCatalog: options.draft.catalog,
    preview: options.previewFor(options.draft),
    alternatives: safeAlternatives(
      options.alternativesFor ?? defaultAlternativesFor,
      options.draft,
    ),
    evidence: { state: "idle" },
    screen: "shape",
    history: [],
    focus: { shape: "app" },
    scroll: {},
    inputPaths: {},
    inputStatus: {},
    viewport: options.viewport,
    terminal: options.terminal,
    operation: { kind: "idle" },
    resolution: options.resolution ?? false,
    resolveProgress: [],
    save: { state: "idle" },
    inlineExecution: Boolean(options.inlineExecution),
    exportStatus: { state: "idle" },
    inspect: initialInspect(),
    clock: options.clock ?? Date.now(),
    effects: [],
    nextId: 1,
  };
  return withScroll(base);
}

/** A programming error in the comparison must surface, so only known failures are tolerated. */
function safeAlternatives(
  compute: (draft: IntentDraft) => AlternativesResult,
  draft: IntentDraft,
): AlternativesResult {
  return compute(draft);
}
const MAX_BUFFER = 128;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;
export function validateName(value: string): string | undefined {
  return editorFor("name")!.validate(value);
}

/**
 * Focus is a stable control id, but a list can change under it (the
 * comparison reorders after a choice, a policy row disappears). When the id
 * is gone, focus moves to the first enabled control instead of vanishing.
 */
function normalizeFocus(state: UiState): UiState {
  const focused = state.focus[state.screen];
  const controls = controlsFor(state.screen, state);
  if (focused === undefined && controls.length === 0) return state;
  if (controls.some((c) => c.id === focused && c.enabled)) return state;
  const first = controls.find((c) => c.enabled);
  if (!first || first.id === focused) return state;
  return { ...state, focus: { ...state.focus, [state.screen]: first.id } };
}
/** Focusing a phase row shows that phase's output; "All output" shows everything. */
function syncLogPhase(state: UiState): UiState {
  const view = state.execution;
  const id = focusedControl(state)?.id;
  if (!view || state.screen !== "review" || !id?.startsWith("phase."))
    return state;
  const next = selectLogPhase(view, id === "phase.all" ? "all" : id.slice(6));
  return next === view ? state : { ...state, execution: next };
}
function withScroll(state: UiState): UiState {
  const controls = controlsFor(state.screen, state);
  const layout = selectLayout(state.viewport);
  const index = controls.findIndex((c) => c.id === focusedControl(state)?.id);
  const scroll = ensureVisible(
    state.scroll[state.screen] ?? 0,
    Math.max(0, index),
    layout.controlRows,
    controls.length,
  );
  return state.scroll[state.screen] === scroll
    ? state
    : { ...state, scroll: { ...state.scroll, [state.screen]: scroll } };
}
const effect = (
  state: UiState,
  body:
    Omit<Effect, "id"> | ({ type: Effect["type"] } & Record<string, unknown>),
): UiState => ({
  ...state,
  effects: [...state.effects, { id: state.nextId, ...body } as Effect],
  nextId: state.nextId + 1,
});
const withNotice = (state: UiState, notice: string): UiState => ({
  ...state,
  notice,
});
/** A read that was stopped shows as not read, never as a result. */
const notLoading = <T>(part: Part<T>): Part<T> =>
  part.state === "loading" ? { state: "idle" } : part;
const busy = (state: UiState): boolean =>
  state.operation.kind === "running" ||
  state.operation.kind === "cancelling" ||
  state.inspect.mode === "running" ||
  state.inspect.mode === "upgrading";
const requirementDefaults = requirementsSchema.parse({});
const isLoadKind = (value: string): value is LoadTarget =>
  (inputKinds as readonly string[]).includes(value);
const rotate = (
  values: readonly string[],
  current: string,
  direction: 1 | -1,
) =>
  values[
    (Math.max(0, values.indexOf(current)) + direction + values.length) %
      values.length
  ]!;

/**
 * The only state transition function: pure, total over its action union, and
 * the sole producer of effects. Rejected actions return the state with a
 * visible notice and no effect.
 */
export function createReducer(deps: Dependencies) {
  /** Commit an edit as the new requested value; invalidates dependent work. */
  const commit = (
    state: UiState,
    edit: Parameters<typeof editDraft>[1],
  ): UiState => {
    if (busy(state))
      return withNotice(
        state,
        "A running operation blocks edits. Press Ctrl+C to cancel it first.",
      );
    const draft = editDraft(state.draft, edit);
    let next: UiState = {
      ...state,
      draft,
      preview: deps.previewFor(draft, state.preview),
      alternatives: safeAlternatives(
        deps.alternativesFor ?? defaultAlternativesFor,
        draft,
      ),
      // Evidence read for the old draft no longer describes this one.
      evidence:
        state.evidence.state === "idle" ? state.evidence : { state: "idle" },
    };
    next = reconcileInspect(state, next);
    const op = state.operation;
    if (op.kind === "resolving")
      next = effect(
        { ...next, operation: { kind: "idle" } },
        {
          type: "cancel-resolve",
          requestId: op.requestId,
        },
      );
    else if (
      op.kind === "resolved-review" ||
      op.kind === "resolve-failed" ||
      op.kind === "terminal-result"
    )
      next = { ...next, operation: { kind: "idle" } };
    // Any edit makes a frozen review unusable; nothing of it is kept.
    if (next.operation.kind === "idle") {
      const { resolved: _resolved, ...kept } = next;
      void _resolved;
      next = { ...kept, resolveProgress: [], save: { state: "idle" } };
    }
    return next;
  };
  /** Stop the in-flight read and show its parts as not read. */
  const cancelInspect = (state: UiState): UiState => {
    const { active } = state.inspect;
    if (!active) return state;
    const { active: _a, ...rest } = state.inspect;
    void _a;
    return effect(
      {
        ...state,
        inspect: {
          ...rest,
          doctor: notLoading(rest.doctor),
          inventory: notLoading(rest.inventory),
          artifact: notLoading(rest.artifact),
          preview: notLoading(rest.preview),
          history: notLoading(rest.history),
          run: notLoading(rest.run),
          mode: rest.mode === "reviewing" ? "browse" : rest.mode,
        },
      },
      { type: "cancel-inspect", requestId: active.requestId },
    );
  };
  /**
   * A changed draft ends what no longer describes it: diagnostics were for
   * another plan or output, and an inventory, artifact or review was read from
   * another cache.
   */
  const reconcileInspect = (before: UiState, after: UiState): UiState => {
    const i = after.inspect;
    const cacheChanged =
      before.draft.execution.cache !== after.draft.execution.cache;
    const outputChanged =
      before.draft.execution.output !== after.draft.execution.output;
    if (
      i.doctor.state === "idle" &&
      !cacheChanged &&
      !outputChanged &&
      i.mode === "browse"
    )
      return after;
    let next = after;
    if (
      i.active &&
      (i.active.job === "doctor" || cacheChanged || outputChanged)
    )
      next = cancelInspect(next);
    const current = next.inspect;
    return {
      ...next,
      inspect: cacheChanged
        ? { ...initialInspect() }
        : {
            ...current,
            doctor: { state: "idle" },
            ...(outputChanged && current.mode === "confirm"
              ? { mode: "browse", op: undefined, review: undefined }
              : {}),
          },
    } as UiState;
  };
  const startInspect = (
    state: UiState,
    job: InspectJob,
    patch: Partial<InspectState>,
  ): UiState => {
    if (state.inspect.active)
      return withNotice(state, "Another inspection is still running.");
    const requestId = state.nextId;
    return effect(
      {
        ...state,
        inspect: {
          ...state.inspect,
          outcome: undefined,
          ...patch,
          active: { requestId, job: job.kind },
        },
      },
      { type: "inspect", requestId, job },
    );
  };
  const activateInspect = (state: UiState, control: ControlDef): UiState => {
    const i = state.inspect;
    const cache = state.draft.execution.cache;
    const cacheOpt = cache ? { cache } : {};
    const typed = (key: string) => (state.inputPaths[key] ?? "").trim();
    const id = control.id;
    if (id === "inspect.diagnose") {
      const op = state.operation;
      // Probes follow the frozen plan only when it is the current review.
      const plan =
        op.kind === "resolved-review" &&
        op.revision === state.draft.inputRevision
          ? state.resolved?.plan
          : undefined;
      const output = state.draft.execution.output;
      return startInspect(
        state,
        {
          kind: "doctor",
          ...(plan ? { plan } : {}),
          ...(output ? { output } : {}),
        },
        { doctor: { state: "loading" } },
      );
    }
    if (id === "inspect.inventory")
      return startInspect(
        state,
        { kind: "inventory", ...cacheOpt },
        { inventory: { state: "loading" }, view: "cache" },
      );
    if (id === "inspect.history")
      return startInspect(
        state,
        { kind: "history", ...cacheOpt },
        { history: { state: "loading" }, view: "history" },
      );
    if (id.startsWith("run.")) {
      const runId = id.slice(4);
      return startInspect(
        state,
        { kind: "run", id: runId, ...cacheOpt },
        { selectedRun: runId, run: { state: "loading" } },
      );
    }
    if (id.startsWith("artifact.")) {
      const artifactId = id.slice(9);
      return startInspect(
        state,
        { kind: "artifact", id: artifactId, ...cacheOpt },
        {
          selected: artifactId,
          artifact: { state: "loading" },
          preview: { state: "idle" },
          previewPath: undefined,
        },
      );
    }
    if (id.startsWith("file.")) {
      const file =
        i.artifact.state === "ready"
          ? i.artifact.value.files[Number(id.slice(5))]
          : undefined;
      if (!file || !i.selected) return state;
      return startInspect(
        state,
        { kind: "preview", id: i.selected, path: file.path, ...cacheOpt },
        { preview: { state: "loading" }, previewPath: file.path },
      );
    }
    if (id === "inspect.export" || id === "inspect.replay") {
      if (!i.selected || i.artifact.state !== "ready")
        return withNotice(state, "Inspect an artifact first.");
      let request: ArtifactOpRequest;
      if (id === "inspect.export") {
        const destination = typed("inspect.exportPath");
        if (!destination)
          return withNotice(state, "Type a new destination path first.");
        request = { kind: "export", id: i.selected, destination, ...cacheOpt };
      } else {
        const output =
          typed("inspect.replayOutput") || state.draft.execution.output;
        const name = typed("inspect.replayName");
        request = {
          kind: "replay",
          id: i.selected,
          ...(output ? { output } : {}),
          ...(name ? { name } : {}),
          ...cacheOpt,
        };
      }
      return startInspect(
        state,
        { kind: "review-op", request },
        { mode: "reviewing", op: request, review: undefined },
      );
    }
    if (id === "inspect.upgrade") {
      if (!i.selected || i.artifact.state !== "ready")
        return withNotice(state, "Inspect the target artifact first.");
      const project = typed("inspect.upgradeProject");
      if (!project)
        return withNotice(state, "Type the project folder to upgrade first.");
      return startInspect(
        state,
        {
          kind: "upgrade-review",
          project,
          target: i.selected,
          keepLocal: [],
          ...cacheOpt,
        },
        {
          mode: "upgrade",
          upgrade: {
            project,
            target: i.selected,
            keepLocal: [],
            review: { state: "loading" },
          },
        },
      );
    }
    if (id === "up.back" || id === "up.done")
      return {
        ...state,
        inspect: {
          ...i,
          mode: "browse",
          upgrade: undefined,
          progress: undefined,
          stopRequested: false,
          upgradeOutcome: undefined,
        },
      };
    if (id === "up.wait") return withNotice(state, "Rebuilding the review.");
    if (id === "up.apply") {
      const review = i.upgrade?.review;
      if (i.mode !== "upgrade" || review?.state !== "ready")
        return withNotice(state, "Review the upgrade first.");
      if (!review.value.canApply)
        return withNotice(
          state,
          "Apply is unavailable: resolve every conflict (keep local) and every manual migration first.",
        );
      return startInspect(
        state,
        { kind: "upgrade-apply", plan: review.value.plan, ...cacheOpt },
        {
          mode: "upgrading",
          progress: { total: 0, completed: [] },
          stopRequested: false,
          upgradeOutcome: undefined,
        },
      );
    }
    if (id === "up.stop") return stopUpgrade(state);
    if (id.startsWith("up.file.")) {
      const upgrade = i.upgrade;
      if (!upgrade || i.mode !== "upgrade")
        return withNotice(state, "Review the upgrade first.");
      const path = id.slice(8);
      const keepLocal = upgrade.keepLocal.includes(path)
        ? upgrade.keepLocal.filter((p) => p !== path)
        : [...upgrade.keepLocal, path];
      // The engine rebuilds the review; Apply stays off until it is shown.
      return startInspect(
        state,
        {
          kind: "upgrade-review",
          project: upgrade.project,
          target: upgrade.target,
          keepLocal,
          ...cacheOpt,
        },
        {
          upgrade: { ...upgrade, keepLocal, review: { state: "loading" } },
        },
      );
    }
    if (id === "inspect.confirm") {
      if (i.mode !== "confirm" || !i.op || !i.review || i.review.collision)
        return withNotice(state, "Review a destination first.");
      return startInspect(
        state,
        { kind: "run-op", request: i.op, review: i.review },
        { mode: "running" },
      );
    }
    if (id === "inspect.back" || id === "inspect.done")
      return {
        ...state,
        inspect: {
          ...i,
          mode: "browse",
          op: undefined,
          review: undefined,
          outcome: undefined,
        },
      };
    if (id === "inspect.cancel") return inspectEscape(state);
    if (id === "inspect.wait")
      return withNotice(state, "Writing; this finishes on its own.");
    return state;
  };
  /** One cooperative stop request; the engine halts at its next safe boundary. */
  const stopUpgrade = (state: UiState): UiState => {
    const { active } = state.inspect;
    if (state.inspect.mode !== "upgrading" || !active)
      return withNotice(state, "Nothing is running.");
    if (state.inspect.stopRequested)
      return withNotice(
        state,
        "Already stopping at the next safe boundary; nothing is rolled back.",
      );
    return effect(
      { ...state, inspect: { ...state.inspect, stopRequested: true } },
      { type: "cancel-upgrade", requestId: active.requestId },
    );
  };
  /** Esc on the inspect screen: undo the innermost thing, else go back. */
  const inspectEscape = (state: UiState): UiState => {
    const i = state.inspect;
    if (i.mode === "running")
      return withNotice(state, "Writing; this finishes on its own.");
    if (i.mode === "upgrading") return stopUpgrade(state);
    if (i.mode === "upgraded")
      return activateInspect(state, {
        id: "up.done",
        kind: "action",
        label: "Done",
        enabled: true,
      });
    if (i.mode === "upgrade")
      return activateInspect(
        i.upgrade?.review.state === "loading" ? cancelInspect(state) : state,
        { id: "up.back", kind: "action", label: "Back", enabled: true },
      );
    if (i.mode === "reviewing")
      return cancelInspect({
        ...state,
        inspect: { ...i, mode: "browse", op: undefined },
      });
    if (i.mode === "confirm" || i.mode === "result")
      return {
        ...state,
        inspect: {
          ...i,
          mode: "browse",
          op: undefined,
          review: undefined,
          outcome: undefined,
        },
      };
    if (i.active) return cancelInspect(state);
    return back(state);
  };
  /** Begin a deliberate resolution of the current draft. */
  const startResolution = (state: UiState, refresh: boolean): UiState => {
    const op = state.operation;
    if (op.kind === "resolving")
      return withNotice(state, "Resolution is already in progress.");
    if (op.kind === "running" || op.kind === "cancelling")
      return withNotice(state, "A running operation blocks resolving.");
    if (state.preview.status === "invalid" || state.editor)
      return withNotice(state, "Fix the highlighted problem first.");
    const problem = executionProblem(state.draft);
    if (problem) return withNotice(state, problem);
    const requestId = state.nextId;
    const { resolved: _resolved, ...kept } = state;
    void _resolved;
    return effect(
      {
        ...kept,
        resolveProgress: [],
        save: { state: "idle" },
        operation: {
          kind: "resolving",
          requestId,
          revision: state.draft.inputRevision,
        },
      },
      {
        type: "resolve",
        requestId,
        revision: state.draft.inputRevision,
        draft: state.draft,
        refresh,
      },
    );
  };
  const closeEditor = (state: UiState): UiState => {
    const { editor: _editor, ...rest } = state;
    void _editor;
    return rest;
  };
  const openEditor = (
    state: UiState,
    control: ControlDef,
    buffer: (initial: string) => string,
  ): UiState => {
    const spec = editorFor(control.id);
    if (!spec) return state;
    const original =
      state.editor?.control === control.id
        ? state.editor.original
        : spec.initial(state.draft, state.inputPaths);
    const current =
      state.editor?.control === control.id ? state.editor.buffer : original;
    const next = buffer(current).slice(0, MAX_BUFFER);
    const error = spec.validate(next);
    return {
      ...state,
      editor: {
        control: control.id,
        buffer: next,
        original,
        ...(error ? { error } : {}),
      },
    };
  };
  /** Returns the state with the editor committed, or with its error retained. */
  const commitEditor = (state: UiState): UiState => {
    const editor = state.editor;
    if (!editor) return state;
    const spec = editorFor(editor.control);
    if (!spec) return closeEditor(state);
    const error = spec.validate(editor.buffer);
    if (error) return { ...state, editor: { ...editor, error } };
    const closed = closeEditor(state);
    if (editor.buffer === editor.original) return closed;
    const target = spec.commit(editor.buffer);
    if ("path" in target)
      return {
        ...closed,
        inputPaths: {
          ...closed.inputPaths,
          [target.path.key]: target.path.value,
        },
      };
    return commit(closed, target.edit);
  };
  const move = (state: UiState, to: string): UiState =>
    withScroll({ ...state, focus: { ...state.focus, [state.screen]: to } });
  const step = (state: UiState, direction: 1 | -1, wrap: boolean): UiState => {
    const controls = enabledControls(state);
    if (!controls.length) return state;
    const current = controls.findIndex(
      (c) => c.id === focusedControl(state)?.id,
    );
    let index = current + direction;
    if (wrap) index = (index + controls.length) % controls.length;
    else index = Math.min(controls.length - 1, Math.max(0, index));
    return move(state, controls[index]!.id);
  };
  /** Start the reviewed plan: only from the displayed, current, resolved review. */
  const startExecution = (state: UiState, now: number): UiState => {
    const op = state.operation;
    if (
      op.kind !== "resolved-review" ||
      op.revision !== state.draft.inputRevision ||
      !state.resolved
    )
      return withNotice(state, "Review the resolved plan before creating.");
    const { plan, review } = state.resolved;
    const operationId = state.nextId;
    return effect(
      {
        ...state,
        operation: { kind: "running", operationId },
        clock: now,
        execution: createExecution(
          operationId,
          plannedPhases(plan, review),
          verificationOutlook(state.draft).filter(
            (o) => o.status === "unavailable",
          ),
          now,
        ),
        exportStatus: { state: "idle" },
        focus: { ...state.focus, review: "phase.all" },
      },
      { type: "execute", operationId, plan, review, draft: state.draft },
    );
  };
  /** Leave the interface after a finished run, handing back its settled result. */
  const finishExecuted = (state: UiState): UiState => {
    const result = state.execution?.result;
    const op = state.operation;
    if (op.kind !== "terminal-result" || !result)
      return withNotice(state, "Wait for the run to finish.");
    return finish(state, {
      kind: "executed",
      draft: state.draft,
      status: op.outcome,
      result,
    });
  };
  const navigate = (state: UiState, screen: ScreenId): UiState => {
    if (screen === state.screen) return state;
    if (busy(state))
      return withNotice(
        state,
        "A running operation owns the screen. Ctrl+C cancels it.",
      );
    if (screen === "review") {
      if (state.preview.status === "invalid")
        return withNotice(state, "Fix the highlighted problem before review.");
    } else if (!state.available.includes(screen))
      return withNotice(state, `The ${screen} screen is not available yet.`);
    const entered = state.focus[screen] ?? controlsFor(screen, state)[0]?.id;
    const leaving = state.screen === "inspect" ? cancelInspect(state) : state;
    const next = withScroll({
      ...leaving,
      history: [...state.history, state.screen],
      screen,
      focus: entered ? { ...state.focus, [screen]: entered } : state.focus,
    });
    if (screen !== "review" || !state.resolution) return next;
    // Review requires a resolved plan: reuse a current one, else resolve now.
    const op = next.operation;
    if (
      op.kind === "resolved-review" &&
      op.revision === next.draft.inputRevision
    )
      return next;
    return startResolution(next, false);
  };
  const back = (state: UiState): UiState => {
    if (busy(state))
      return withNotice(
        state,
        "A running operation owns the screen. Ctrl+C cancels it.",
      );
    const previous = state.history.at(-1);
    if (!previous) return state;
    let base = state.screen === "inspect" ? cancelInspect(state) : state;
    // Leaving while resolving cancels the owned work; a late result is dropped.
    if (state.screen === "review" && state.operation.kind === "resolving")
      base = effect(
        { ...state, operation: { kind: "idle" }, resolveProgress: [] },
        { type: "cancel-resolve", requestId: state.operation.requestId },
      );
    return withScroll({
      ...base,
      screen: previous,
      history: state.history.slice(0, -1),
    });
  };
  const finish = (state: UiState, outcome: Outcome): UiState =>
    effect({ ...state, outcome }, { type: "finish", outcome });

  /** Cycle a choice control; skips options the loaded policies forbid when known. */
  const cycleChoice = (
    state: UiState,
    control: ControlDef,
    direction: 1 | -1,
  ): UiState => {
    const choices = choicesFor(control.id, state.draft);
    const current = currentChoice(control.id, state.draft);
    if (!choices || current === undefined) return state;
    const viable = (value: string): boolean => {
      if (state.preview.status !== "valid" || !state.preview.detail)
        return true;
      const { setup } = state.preview.detail;
      if (control.id === "adapter")
        return (
          value === "auto" ||
          (setup.adapters.find((a) => a.id === value)?.viable ?? true)
        );
      if (control.id === "channel")
        return setup.channels.find((c) => c.id === value)?.viable ?? true;
      return true;
    };
    let value = current;
    for (let i = 0; i < choices.length; i++) {
      value = rotate(choices, value, direction);
      if (viable(value)) break;
    }
    if (value === current)
      return withNotice(
        state,
        "No other option is allowed by the current policies.",
      );
    const edit = chooseEdit(control.id, value);
    return edit ? commit(state, edit) : state;
  };
  const toggleControl = (state: UiState, control: ControlDef): UiState => {
    if (control.id.startsWith("feature.")) {
      const result = toggleFeature(state.draft, control.id.slice(8) as never);
      return "rejected" in result
        ? withNotice(state, result.rejected)
        : commit(state, result.edit);
    }
    if (control.id === "offline")
      return commit(state, { offline: !state.draft.offline });
    if (control.id === "install")
      return commit(state, {
        execution: { install: !state.draft.execution.install },
      });
    if (control.id === "verify")
      return commit(state, {
        execution: { verify: !state.draft.execution.verify },
      });
    return state;
  };
  const startLoad = (state: UiState, kind: LoadTarget): UiState => {
    const path = (state.inputPaths[`${kind}.path`] ?? "").trim();
    if (!path)
      return withNotice(
        state,
        "Type a file path first; typing does not read it.",
      );
    if (busy(state))
      return withNotice(state, "A running operation blocks edits.");
    const requestId = state.nextId;
    return effect(
      {
        ...state,
        inputStatus: {
          ...state.inputStatus,
          [kind]: {
            state: "loading",
            requestId,
            revision: state.draft.inputRevision,
          },
        },
      },
      { type: "load", requestId, kind, path, draft: state.draft },
    );
  };
  const activate = (state: UiState, control: ControlDef): UiState => {
    if (control.id === "review") return navigate(state, "review");
    if (control.id === "back") {
      // While resolving, Enter is consumed: only Esc cancels, so repeated
      // Enter can neither cancel nor confirm anything.
      if (state.screen === "review" && state.operation.kind === "resolving")
        return withNotice(
          state,
          "Resolving. Esc cancels; Enter does nothing here.",
        );
      return back(state);
    }
    if (control.id === "create") {
      if (state.preview.status === "invalid")
        return withNotice(state, "Fix the highlighted problem first.");
      const problem = executionProblem(state.draft);
      if (problem) return withNotice(state, problem);
      if (!state.resolution)
        return finish(state, { kind: "submit", draft: state.draft });
      // Create is only possible from the displayed, current, resolved review.
      const op = state.operation;
      if (
        op.kind !== "resolved-review" ||
        op.revision !== state.draft.inputRevision ||
        !state.resolved
      )
        return withNotice(state, "Review the resolved plan before creating.");
      if (state.inlineExecution) return startExecution(state, state.clock);
      return finish(state, {
        kind: "submit",
        draft: state.draft,
        resolved: state.resolved,
      });
    }
    if (
      control.id.startsWith("inspect.") ||
      control.id.startsWith("artifact.") ||
      control.id.startsWith("run.") ||
      control.id.startsWith("up.") ||
      control.id.startsWith("file.")
    )
      return activateInspect(state, control);
    if (control.id === "exit") return finishExecuted(state);
    if (control.id.startsWith("phase.")) return state;
    if (control.id === "export") {
      const view = state.execution;
      if (!view?.result)
        return withNotice(state, "Wait for the run to finish.");
      const path = (state.inputPaths["export.path"] ?? "").trim();
      if (!path)
        return withNotice(state, "Type a file path to export to first.");
      if (state.exportStatus.state === "saving")
        return withNotice(state, "Already exporting.");
      const requestId = state.nextId;
      return effect(
        { ...state, exportStatus: { state: "saving", requestId } },
        { type: "export-summary", requestId, path, summary: summaryOf(view) },
      );
    }
    if (control.id === "retry") return startResolution(state, false);
    if (control.id === "refresh") {
      if (state.draft.channel !== "fresh" || state.draft.offline)
        return withNotice(
          state,
          "Refresh needs the fresh channel with Offline off.",
        );
      return startResolution(state, true);
    }
    if (control.id === "save") {
      const resolved = state.resolved;
      if (state.operation.kind !== "resolved-review" || !resolved)
        return withNotice(state, "Resolve and review a plan before saving it.");
      const path = (state.inputPaths["review.savePath"] ?? "").trim();
      if (!path) return withNotice(state, "Type a file path to save to first.");
      if (state.save.state === "saving")
        return withNotice(state, "Already saving.");
      const requestId = state.nextId;
      return effect(
        { ...state, save: { state: "saving", requestId } },
        { type: "save-plan", requestId, plan: resolved.plan, path },
      );
    }
    if (control.id.startsWith("alt.")) {
      const choice = state.alternatives.alternatives.find(
        (a) => `alt.${a.id}` === control.id,
      );
      if (!choice) return state;
      if (choice.id === "current")
        return withNotice(state, "That is already your current choice.");
      // Only the named requested fields change; loaded inputs and settings stay.
      return commit(state, choice.patch);
    }
    if (control.id === "recipe.read") {
      if (state.preview.status === "invalid")
        return withNotice(
          state,
          "Fix the highlighted problem first; evidence needs a valid project.",
        );
      if (state.evidence.state === "reading")
        return withNotice(state, "Already reading.");
      const requestId = state.nextId;
      return effect(
        {
          ...state,
          evidence: {
            state: "reading",
            requestId,
            revision: state.draft.inputRevision,
          },
        },
        { type: "read-evidence", requestId, draft: state.draft },
      );
    }
    if (control.id === "req.reset")
      return commit(state, { requirements: requirementDefaults });
    if (control.id === "databaseEnv.load") {
      const path = state.draft.execution.databaseEnv;
      if (!path)
        return withNotice(
          state,
          "Type the env file path first; typing does not read it.",
        );
      const requestId = state.nextId;
      return effect(
        {
          ...state,
          inputStatus: {
            ...state.inputStatus,
            databaseEnv: {
              state: "loading",
              requestId,
              revision: state.draft.inputRevision,
            },
          },
        },
        {
          type: "load",
          requestId,
          kind: "databaseEnv",
          path,
          draft: state.draft,
        },
      );
    }
    if (control.id === "databaseEnv.clear")
      return commit(
        state,
        clearLoaded("databaseEnv", state.draft, state.baseCatalog),
      );
    const [kind, verb] = control.id.split(".") as [string, string];
    if (isLoadKind(kind) && verb === "load") return startLoad(state, kind);
    if (isLoadKind(kind) && kind !== "policy" && verb === "clear")
      return commit(state, clearLoaded(kind, state.draft, state.baseCatalog));
    return state;
  };

  function reduce(previous: UiState, action: Action): UiState {
    const next = transition(previous, action);
    return next === previous
      ? previous
      : withScroll(syncLogPhase(normalizeFocus(next)));
  }
  function transition(previous: UiState, action: Action): UiState {
    // A notice is the reason for the last rejection only.
    const state: UiState =
      previous.notice === undefined
        ? previous
        : (({ notice: _notice, ...rest }) => (void _notice, rest))(previous);
    // Once an outcome is chosen nothing else may produce effects.
    if (state.outcome && action.type !== "ack") return state;
    switch (action.type) {
      case "key": {
        // Mapped against the state at the moment of the keypress, never a stale render.
        const mapped = mapKey(state, action.key);
        if (!mapped) return state;
        if (selectLayout(state.viewport).mode === "size-help") {
          // Nothing can change invisibly: only leaving is allowed.
          if (mapped.type === "cancel") return reduce(state, mapped);
          return mapped.type === "escape"
            ? reduce(state, { type: "cancel", source: "q" })
            : state;
        }
        return reduce(state, mapped);
      }
      case "focus": {
        const settled = commitEditor(state);
        if (settled.editor) return settled; // invalid buffer: stay and show why
        return step(settled, action.direction, true);
      }
      case "focus-to": {
        const target = enabledControls(state).find(
          (c) => c.id === action.control,
        );
        if (!target) return withNotice(state, "That control is not available.");
        const settled = commitEditor(state);
        return settled.editor ? settled : move(settled, target.id);
      }
      case "adjust": {
        const control = focusedControl(state);
        if (state.editor || !control) return state;
        if (control.kind === "policy") {
          const index = state.draft.policies.findIndex(
            (p) => `policy:${p.id}` === control.id,
          );
          const edit = movePolicy(state.draft, index, action.direction);
          return edit ? commit(state, edit) : state;
        }
        if (control.kind === "toggle") return toggleControl(state, control);
        if (control.id === "recipe.select") {
          const current =
            state.recipeId ??
            (state.preview.status === "valid"
              ? state.preview.recommendation.recipe
              : recipeIds[0]!);
          return {
            ...state,
            recipeId: rotate(recipeIds, current, action.direction),
          };
        }
        if (
          control.id.startsWith("req.") ||
          control.id === "adapter" ||
          control.id === "channel"
        )
          return cycleChoice(state, control, action.direction);
        if (control.kind !== "slider" && control.kind !== "choice")
          return state;
        const profile = changeField(
          state.draft.profile,
          control.id as FieldKey,
          action.direction,
          action.extreme,
        );
        if (JSON.stringify(profile) === JSON.stringify(state.draft.profile))
          return state;
        return commit(state, { profile });
      }
      case "toggle": {
        const control = focusedControl(state);
        if (state.editor || control?.kind !== "toggle") return state;
        return toggleControl(state, control);
      }
      case "reset-field": {
        const control = focusedControl(state);
        if (
          state.editor ||
          !control?.id.startsWith("req.") ||
          control.id === "req.reset"
        )
          return state;
        const key = control.id.slice(4) as keyof typeof requirementDefaults;
        if (state.draft.requirements[key] === requirementDefaults[key])
          return withNotice(state, "Already the default.");
        return commit(state, {
          requirements: { [key]: requirementDefaults[key] },
        });
      }
      case "remove-item": {
        const control = focusedControl(state);
        if (state.editor || control?.kind !== "policy") return state;
        const index = state.draft.policies.findIndex(
          (p) => `policy:${p.id}` === control.id,
        );
        const edit = removePolicy(state.draft, index);
        if (!edit) return state;
        const removed = commit(state, edit);
        return removed.draft === state.draft
          ? removed
          : {
              ...removed,
              focus: { ...removed.focus, [removed.screen]: "policy.load" },
            };
      }
      case "type": {
        const control = focusedControl(state);
        const spec = control ? editorFor(control.id) : undefined;
        if (!control || !spec) return state;
        const text = action.text.replace(CONTROL_CHARS, "");
        if (!text || !spec.accepts(text)) return state;
        // Typing a number replaces the value; text and paths are edited in place.
        const fresh = spec.kind === "number" && state.editor === undefined;
        return openEditor(
          state,
          control,
          (current) => (fresh ? "" : current) + text,
        );
      }
      case "erase":
      case "clear-editor": {
        const control = focusedControl(state);
        if (!control || !editorFor(control.id)) return state;
        // A slider only has an editor once a digit started one.
        if (control.kind === "slider" && !state.editor) return state;
        return openEditor(state, control, (current) =>
          action.type === "clear-editor" ? "" : current.slice(0, -1),
        );
      }
      case "enter": {
        if (state.editor) {
          const settled = commitEditor(state);
          return settled.editor ? settled : step(settled, 1, false);
        }
        const control = focusedControl(state);
        if (!control) return state;
        if (control.kind === "action") return activate(state, control);
        if (control.kind === "toggle") return toggleControl(state, control);
        return step(state, 1, false);
      }
      case "escape": {
        if (state.editor) return closeEditor(state);
        if (state.screen === "inspect") return inspectEscape(state);
        if (state.operation.kind === "terminal-result")
          return finishExecuted(state);
        if (busy(state))
          return withNotice(state, "Ctrl+C cancels the running operation.");
        if (state.history.length) return back(state);
        return finish(state, { kind: "cancel" });
      }
      case "preview": {
        if (state.editor) return state;
        return navigate(state, "review");
      }
      case "navigate": {
        const settled = commitEditor(state);
        return settled.editor ? settled : navigate(settled, action.screen);
      }
      case "cycle-screen": {
        const tops = topLevelScreens.filter((s) => state.available.includes(s));
        const index = tops.indexOf(state.screen);
        if (tops.length < 2 || index < 0) return state;
        const settled = commitEditor(state);
        if (settled.editor) return settled;
        const target =
          tops[(index + action.direction + tops.length) % tops.length]!;
        return navigate(settled, target);
      }
      case "cancel": {
        const op = state.operation;
        if (state.inspect.mode === "running")
          return withNotice(state, "Writing; this finishes on its own.");
        if (state.inspect.mode === "upgrading") return stopUpgrade(state);
        if (op.kind === "running")
          return action.source === "ctrl-c"
            ? effect(
                {
                  ...state,
                  operation: {
                    kind: "cancelling",
                    operationId: op.operationId,
                  },
                },
                { type: "cancel-execute", operationId: op.operationId },
              )
            : withNotice(
                state,
                "Press Ctrl+C to cancel the running operation.",
              );
        if (op.kind === "terminal-result" && state.execution)
          return finishExecuted(state);
        if (op.kind === "cancelling")
          return action.source === "ctrl-c"
            ? effect(state, {
                type: "cancel-execute",
                operationId: op.operationId,
              })
            : withNotice(state, "Cancelling; press Ctrl+C again to force it.");
        if (op.kind === "resolving")
          return effect(
            { ...state, operation: { kind: "idle" } },
            {
              type: "cancel-resolve",
              requestId: op.requestId,
            },
          );
        return finish(state, { kind: "cancel" });
      }
      case "resize":
        return { ...state, viewport: action.viewport };
      case "terminal":
        return { ...state, terminal: action.mode };
      case "ack": {
        const ids = new Set(action.ids);
        return {
          ...state,
          effects: state.effects.filter((e) => !ids.has(e.id)),
        };
      }
      case "evidence-done": {
        const e = state.evidence;
        // Only the active request, for the draft it was started against.
        if (e.state !== "reading" || e.requestId !== action.requestId)
          return state;
        if (e.revision !== state.draft.inputRevision)
          return { ...state, evidence: { state: "idle" } };
        return {
          ...state,
          evidence: {
            state: "ready",
            revision: e.revision,
            assessment: action.assessment,
          },
        };
      }
      case "evidence-failed": {
        const e = state.evidence;
        if (e.state !== "reading" || e.requestId !== action.requestId)
          return state;
        return {
          ...state,
          evidence: { state: "error", message: action.message },
        };
      }
      case "load-done": {
        const status = state.inputStatus[action.kind];
        // Only the active request, against the revision it started from.
        if (
          status?.state !== "loading" ||
          status.requestId !== action.requestId
        )
          return state;
        if (status.revision !== state.draft.inputRevision)
          return {
            ...state,
            inputStatus: {
              ...state.inputStatus,
              [action.kind]: {
                state: "error",
                message:
                  "The project changed while this loaded; load it again.",
              },
            },
          };
        const applied = commit(state, action.result.edit);
        if (applied.draft === state.draft) return applied;
        return {
          ...applied,
          inputStatus: {
            ...applied.inputStatus,
            [action.kind]: { state: "loaded", message: action.result.summary },
          },
        };
      }
      case "load-failed": {
        const status = state.inputStatus[action.kind];
        if (
          status?.state !== "loading" ||
          status.requestId !== action.requestId
        )
          return state;
        // The previous validated input stays exactly as it was.
        return {
          ...state,
          inputStatus: {
            ...state.inputStatus,
            [action.kind]: { state: "error", message: action.message },
          },
        };
      }
      case "inspect-done":
        return {
          ...state,
          inspect: applyInspectResult(
            state.inspect,
            action.requestId,
            action.result,
          ),
        };
      case "inspect-failed":
        return {
          ...state,
          inspect: applyInspectFailure(
            state.inspect,
            action.requestId,
            action.code,
            action.message,
            action.details,
          ),
        };
      case "inspect-progress":
        return {
          ...state,
          inspect: applyInspectProgress(
            state.inspect,
            action.requestId,
            action.progress,
          ),
        };
      case "resolve-start": {
        const op = state.operation;
        if (
          op.kind !== "idle" &&
          op.kind !== "resolve-failed" &&
          !(action.refresh && op.kind === "resolved-review")
        )
          return withNotice(
            state,
            "Resolution is already in progress or finished.",
          );
        return startResolution(state, Boolean(action.refresh));
      }
      case "resolve-done": {
        const op = state.operation;
        // Only the active request for the current revision may attach a result.
        if (
          op.kind !== "resolving" ||
          op.requestId !== action.requestId ||
          action.revision !== state.draft.inputRevision
        )
          return state;
        return {
          ...state,
          operation: {
            kind: "resolved-review",
            requestId: op.requestId,
            revision: op.revision,
            planId: action.review?.plan.id ?? action.planId,
          },
          ...(action.review ? { resolved: action.review } : {}),
          resolveProgress: [],
          // Never Create: the Enter that started this cannot also finish it.
          focus: { ...state.focus, review: "back" },
        };
      }
      case "resolve-failed": {
        const op = state.operation;
        if (op.kind !== "resolving" || op.requestId !== action.requestId)
          return state;
        return {
          ...state,
          operation: {
            kind: "resolve-failed",
            requestId: op.requestId,
            code: action.code,
            message: action.message,
          },
          resolveProgress: [],
          focus: { ...state.focus, review: "back" },
        };
      }
      case "resolve-progress": {
        const op = state.operation;
        if (op.kind !== "resolving" || op.requestId !== action.requestId)
          return state;
        return {
          ...state,
          resolveProgress: [...state.resolveProgress, action.message].slice(-8),
        };
      }
      case "save-done": {
        if (
          state.save.state !== "saving" ||
          state.save.requestId !== action.requestId
        )
          return state;
        return { ...state, save: { state: "saved", message: action.path } };
      }
      case "save-failed": {
        if (
          state.save.state !== "saving" ||
          state.save.requestId !== action.requestId
        )
          return state;
        return { ...state, save: { state: "error", message: action.message } };
      }
      case "resolve-dismiss": {
        const op = state.operation;
        if (op.kind === "resolving")
          return effect(
            { ...state, operation: { kind: "idle" } },
            {
              type: "cancel-resolve",
              requestId: op.requestId,
            },
          );
        if (op.kind === "resolve-failed" || op.kind === "resolved-review")
          return { ...state, operation: { kind: "idle" } };
        return state;
      }
      case "execute-start":
        return startExecution(state, action.now ?? state.clock);
      case "exec-event": {
        const view = state.execution;
        const op = state.operation;
        if (
          !view ||
          view.operationId !== action.operationId ||
          (op.kind !== "running" && op.kind !== "cancelling")
        )
          return state;
        const next = { ...state, execution: applyEvent(view, action.event) };
        // A cancellation observed by the engine (a signal, for example) shows as such.
        return action.event.type === "operation.cancelling" &&
          op.kind === "running"
          ? {
              ...next,
              operation: { kind: "cancelling", operationId: op.operationId },
            }
          : next;
      }
      case "exec-log": {
        const view = state.execution;
        if (!view || view.operationId !== action.operationId) return state;
        return { ...state, execution: appendLog(view, action.lines) };
      }
      case "exec-tick": {
        const view = state.execution;
        const running =
          state.operation.kind === "running" ||
          state.operation.kind === "cancelling";
        return {
          ...state,
          clock: action.now,
          ...(view && running ? { execution: tick(view, action.now) } : {}),
        };
      }
      case "scroll-log": {
        const view = state.execution;
        if (!view) return state;
        const page = Math.max(1, selectLayout(state.viewport).controlRows);
        return { ...state, execution: scrollLog(view, action.pages * page) };
      }
      case "follow-log": {
        const view = state.execution;
        return view ? { ...state, execution: followLog(view) } : state;
      }
      case "export-done": {
        if (
          state.exportStatus.state !== "saving" ||
          state.exportStatus.requestId !== action.requestId
        )
          return state;
        return {
          ...state,
          exportStatus: { state: "saved", message: action.path },
        };
      }
      case "export-failed": {
        if (
          state.exportStatus.state !== "saving" ||
          state.exportStatus.requestId !== action.requestId
        )
          return state;
        return {
          ...state,
          exportStatus: { state: "error", message: action.message },
        };
      }
      case "execute-finished": {
        const op = state.operation;
        const view = state.execution;
        if (
          (op.kind !== "running" && op.kind !== "cancelling") ||
          op.operationId !== action.operationId
        )
          return state;
        return {
          ...state,
          operation: {
            kind: "terminal-result",
            operationId: op.operationId,
            outcome: action.outcome,
          },
          ...(view
            ? {
                execution: action.result
                  ? finishExecution(view, action.result)
                  : view,
              }
            : {}),
          // Land on Exit: the key that was pressed to cancel cannot also leave.
          focus: { ...state.focus, review: "exit" },
        };
      }
      default:
        return assertNever(action);
    }
  }
  return reduce;
}
function assertNever(value: never): never {
  throw new Error(`Unhandled UI action: ${JSON.stringify(value)}`);
}

export interface KeyInput {
  input: string;
  ctrl?: boolean;
  meta?: boolean;
  shift?: boolean;
  escape?: boolean;
  return?: boolean;
  tab?: boolean;
  backspace?: boolean;
  delete?: boolean;
  upArrow?: boolean;
  downArrow?: boolean;
  leftArrow?: boolean;
  rightArrow?: boolean;
  home?: boolean;
  end?: boolean;
  pageUp?: boolean;
  pageDown?: boolean;
}
const EDITING_KINDS: readonly ControlKind[] = ["text", "number", "path"];
/**
 * Translate a keypress into a semantic action using only current state.
 * Printable shortcuts (q, p, b, r, x, [, ]) are inactive while a text, path or
 * number control is focused or while any editor is open, so values can
 * contain them.
 */
export function mapKey(state: UiState, key: KeyInput): Action | undefined {
  if (key.ctrl && key.input === "c")
    return { type: "cancel", source: "ctrl-c" };
  if (key.escape) return { type: "escape" };
  // Ctrl+R resets a requirement even where plain letters are typed text.
  if (key.ctrl && key.input === "r") return { type: "reset-field" };
  if (key.tab) return { type: "focus", direction: key.shift ? -1 : 1 };
  if (key.downArrow) return { type: "focus", direction: 1 };
  if (key.upArrow) return { type: "focus", direction: -1 };
  if (key.return) return { type: "enter" };
  const control = focusedControl(state);
  const executing =
    state.screen === "review" &&
    state.execution !== undefined &&
    ["running", "cancelling", "terminal-result"].includes(state.operation.kind);
  if (executing) {
    // The log scrolls independently of focus and never changes the operation.
    if (key.pageUp) return { type: "scroll-log", pages: 1 };
    if (key.pageDown) return { type: "scroll-log", pages: -1 };
    if (key.home && control?.kind === "phase")
      return { type: "scroll-log", pages: 100000 };
    if (key.end && control?.kind === "phase") return { type: "follow-log" };
  }
  const editing =
    state.editor !== undefined ||
    (control !== undefined && EDITING_KINDS.includes(control.kind));
  if (editing) {
    if (key.ctrl && key.input === "u") return { type: "clear-editor" };
    if (key.backspace || key.delete) return { type: "erase" };
    if (!key.ctrl && !key.meta && key.input)
      return { type: "type", text: key.input };
    return undefined;
  }
  // A slider accepts typed digits as an exact-value editor.
  if (
    control?.kind === "slider" &&
    !key.ctrl &&
    !key.meta &&
    /^[0-9.]+$/.test(key.input)
  )
    return { type: "type", text: key.input };
  if (control?.kind === "policy" && !key.ctrl && !key.meta) {
    if (key.backspace || key.delete || key.input === "x")
      return { type: "remove-item" };
  }
  if (control?.kind === "toggle" && key.input === " ")
    return { type: "toggle" };
  if (key.leftArrow || key.home)
    return {
      type: "adjust",
      direction: -1,
      ...(key.home ? { extreme: "min" as const } : {}),
    };
  if (key.rightArrow || key.end)
    return {
      type: "adjust",
      direction: 1,
      ...(key.end ? { extreme: "max" as const } : {}),
    };
  if (key.ctrl || key.meta) return undefined;
  if (key.input === "q") return { type: "cancel", source: "q" };
  if (key.input === "p") return { type: "preview" };
  if (executing && key.input === "f") return { type: "follow-log" };
  if (key.input === "r") return { type: "reset-field" };
  if (key.input === "b" && state.screen === "review") return { type: "escape" };
  if (key.input === "]") return { type: "cycle-screen", direction: 1 };
  if (key.input === "[") return { type: "cycle-screen", direction: -1 };
  return undefined;
}
