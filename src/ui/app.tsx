import { useEffect, useRef, useState, type Dispatch } from "react";
import { Box, Text, useApp, useInput, useStdout } from "ink";
import {
  assessEvidence,
  type EvidenceAssessment,
} from "../application/evidence.js";
import {
  loadInput as defaultLoadInput,
  type InputKind,
  type LoadResult,
} from "../application/inputs.js";
import type { IntentDraft } from "../application/intent.js";
import { messageOf, ProjectError } from "../domain/errors.js";
import {
  generateSettingsFrom,
  startGenerate,
  type ExecuteOptions,
  type GenerateResult,
  type OperationHandle,
} from "../application/execute.js";
import { writeSummary } from "../application/export.js";
import {
  defaultInspection,
  type InspectionServices,
} from "../application/inspection.js";
import type { InspectResult } from "./inspect.js";
import { summarizeFailure, summarizeSuccess } from "../application/results.js";
import type { LogLine } from "./execution.js";
import {
  savePlan as defaultSavePlan,
  type ResolvedReview,
  type ResolveSettings,
} from "../application/review.js";
import { useWorkbenchState } from "./controller.js";
import { Footer, Header, Page, SizeHelp } from "./components/Frame.js";
import { paletteFor } from "./components/palette.js";
import { selectLayout } from "./layout.js";
import { LinearScreen } from "./screens/LinearScreen.js";
import { ReviewScreen } from "./screens/ReviewScreen.js";
import { ListScreen } from "./screens/ListScreen.js";
import { ShapeScreen } from "./screens/ShapeScreen.js";
import { clipCells } from "./text.js";
import { terminalSafe } from "../operations/sanitize.js";
import {
  type Action,
  createInitialState,
  createReducer,
  defaultPreviewFor,
  type Dependencies,
  type Outcome,
  type ScreenId,
} from "./state.js";
import { detectTerminal, type TerminalMode } from "./terminal.js";

export interface WorkbenchAppProps {
  draft: IntentDraft;
  /** Called once with the chosen outcome; the app then exits its Ink instance. */
  onDone: (outcome: Outcome) => void;
  previewFor?: Dependencies["previewFor"];
  setupSummary?: readonly string[] | undefined;
  /** Requested screen-reader rendering; NO_COLOR and TERM are read from the environment. */
  screenReader?: boolean | undefined;
  /** Screens that can be reached; later tasks add to this list. */
  available?: readonly ScreenId[];
  /**
   * Resolves a draft into an immutable plan and review. When given, Create is
   * only possible from a resolved review; when absent the legacy profile-only
   * review is used. Runs only on an explicit action, one at a time.
   */
  resolver?: (
    draft: IntentDraft,
    settings: ResolveSettings,
  ) => Promise<ResolvedReview>;
  savePlan?: (plan: ResolvedReview["plan"], path: string) => Promise<string>;
  /**
   * Runs Create inside the interface, attached to the coordinator. When given
   * (with a resolver) Create starts the reviewed plan here and shows observed
   * progress; otherwise the reviewed plan is handed back to the caller.
   */
  executor?: (
    plan: ResolvedReview["plan"],
    settings: ReturnType<typeof generateSettingsFrom>,
    options: ExecuteOptions,
  ) => OperationHandle;
  writeSummary?: typeof writeSummary;
  /** Read-only diagnostics, cache and artifact services; replaceable so tests can count calls. */
  inspection?: InspectionServices;
  /** Explicit evidence read for the Recipe screen; replaceable so tests can count reads. */
  readEvidence?: (
    draft: IntentDraft,
    cache?: string,
  ) => Promise<EvidenceAssessment>;
  /** Explicit, bounded file loader; replaceable so tests can count reads. */
  loadInput?: (
    kind: InputKind,
    path: string,
    draft: IntentDraft,
  ) => Promise<LoadResult>;
}
/** What the engine recorded when an upgrade stopped partway, bounded for display. */
function interruption(details: unknown): {
  completed?: string[];
  backup?: string;
  cancelled?: boolean;
} {
  const d = (details ?? {}) as {
    completed?: unknown;
    backup?: unknown;
    cancelled?: unknown;
  };
  return {
    completed: Array.isArray(d.completed)
      ? d.completed
          .filter((x): x is string => typeof x === "string")
          .slice(0, 5000)
      : [],
    ...(typeof d.backup === "string" ? { backup: d.backup } : {}),
    cancelled: d.cancelled === true,
  };
}
const DEFAULT_SCREENS: readonly ScreenId[] = [
  "shape",
  "advanced",
  "setup",
  "compare",
  "recipe",
  "inspect",
];

export function WorkbenchApp(props: WorkbenchAppProps) {
  const { exit } = useApp();
  const { stdout } = useStdout();
  // The preview function is fixed for the lifetime of the app.
  const [reduce] = useState(() =>
    createReducer({ previewFor: props.previewFor ?? defaultPreviewFor }),
  );
  const terminal = (): TerminalMode =>
    detectTerminal({
      env: process.env,
      hasColors: stdout.hasColors?.(),
      screenReader: props.screenReader,
    });
  const dispatchRef = useRef<Dispatch<Action>>(() => undefined);
  // Resolutions run one at a time: a replacement waits until the previous one,
  // including its teardown, has fully settled.
  const resolveQueue = useRef<Promise<unknown>>(Promise.resolve());
  const controllers = useRef(new Map<number, AbortController>());
  const stoppers = useRef(new Map<number, AbortController>());
  const runs = useRef(
    new Map<number, { handle: OperationHandle; stop: () => void }>(),
  );
  const [state, dispatch] = useWorkbenchState(
    reduce,
    createInitialState({
      draft: props.draft,
      viewport: { columns: stdout.columns ?? 100, rows: stdout.rows ?? 24 },
      terminal: terminal(),
      previewFor: props.previewFor ?? defaultPreviewFor,
      available: props.available ?? DEFAULT_SCREENS,
      resolution: Boolean(props.resolver),
      inlineExecution: Boolean(props.resolver && props.executor),
    }),
    {
      resolve: (effect) => {
        const { requestId } = effect;
        const resolver = props.resolver;
        if (!resolver) return;
        const controller = new AbortController();
        controllers.current.set(requestId, controller);
        const run = async () => {
          // Cancelled while still queued behind an earlier resolution: never start.
          if (controller.signal.aborted) return;
          try {
            const review = await resolver(effect.draft, {
              signal: controller.signal,
              refresh: effect.refresh,
              onProgress: (message) =>
                dispatchRef.current({
                  type: "resolve-progress",
                  requestId,
                  message: clipCells(terminalSafe(message).text, 120),
                }),
            });
            if (!controller.signal.aborted)
              dispatchRef.current({
                type: "resolve-done",
                requestId,
                revision: effect.revision,
                planId: review.plan.id,
                review,
              });
          } catch (error) {
            if (!controller.signal.aborted)
              dispatchRef.current({
                type: "resolve-failed",
                requestId,
                code:
                  error instanceof ProjectError
                    ? error.code
                    : "OPERATION_FAILED",
                message: clipCells(terminalSafe(messageOf(error)).text, 240),
              });
          } finally {
            controllers.current.delete(requestId);
          }
        };
        resolveQueue.current = resolveQueue.current.then(run, run);
      },
      execute: (effect) => {
        const { operationId } = effect;
        const executor = props.executor ?? startGenerate;
        const settings = generateSettingsFrom(effect.draft);
        let buffer: LogLine[] = [];
        let timer: ReturnType<typeof setTimeout> | undefined;
        // Output is coalesced to at most ten dispatches a second; structural
        // events below go through immediately and are never dropped.
        const flush = () => {
          timer = undefined;
          if (!buffer.length) return;
          const lines = buffer;
          buffer = [];
          dispatchRef.current({ type: "exec-log", operationId, lines });
        };
        const ticker = setInterval(
          () => dispatchRef.current({ type: "exec-tick", now: Date.now() }),
          1000,
        );
        const stop = () => {
          clearInterval(ticker);
          if (timer) clearTimeout(timer);
          timer = undefined;
        };
        let handle: OperationHandle;
        try {
          handle = executor(effect.plan, settings, {
            review: effect.review,
            // SIGTERM follows the same path as Ctrl+C: the coordinator cancels.
            processSignals: true,
            onEvent: (event) => {
              if (event.type === "phase.output") {
                buffer.push({
                  phase: event.phaseId,
                  stream: event.stream,
                  text: event.text,
                });
                timer ??= setTimeout(flush, 100);
              } else
                dispatchRef.current({ type: "exec-event", operationId, event });
            },
          });
        } catch (error) {
          stop();
          void summarizeFailure(error, settings.cache).then((result) =>
            dispatchRef.current({
              type: "execute-finished",
              operationId,
              outcome: "failed",
              result,
            }),
          );
          return;
        }
        runs.current.set(operationId, { handle, stop });
        handle.done.then(
          async (result: GenerateResult) => {
            flush();
            stop();
            runs.current.delete(operationId);
            dispatchRef.current({
              type: "execute-finished",
              operationId,
              outcome: "success",
              result: await summarizeSuccess(result),
            });
          },
          async (error: unknown) => {
            flush();
            stop();
            runs.current.delete(operationId);
            const result = await summarizeFailure(error, settings.cache);
            dispatchRef.current({
              type: "execute-finished",
              operationId,
              outcome: result.cancelled ? "cancelled" : "failed",
              result,
            });
          },
        );
      },
      "cancel-execute": (effect) => {
        // The same path for Ctrl+C: the first call stops orderly, a repeat forces.
        runs.current.get(effect.operationId)?.handle.cancel();
      },
      "export-summary": (effect) => {
        const { requestId } = effect;
        void (props.writeSummary ?? writeSummary)(
          effect.path,
          effect.summary,
        ).then(
          (path) =>
            dispatchRef.current({ type: "export-done", requestId, path }),
          (error: unknown) =>
            dispatchRef.current({
              type: "export-failed",
              requestId,
              message: clipCells(terminalSafe(messageOf(error)).text, 200),
            }),
        );
      },
      inspect: (effect) => {
        const { requestId, job } = effect;
        const services = props.inspection ?? defaultInspection;
        const controller = new AbortController();
        controllers.current.set(requestId, controller);
        // The only place a diagnostic probe, cache read or artifact write starts.
        const call = async (): Promise<InspectResult> => {
          switch (job.kind) {
            case "doctor":
              return {
                kind: "doctor",
                report: await services.diagnose(job.plan, {
                  ...(job.output ? { output: job.output } : {}),
                  signal: controller.signal,
                }),
              };
            case "inventory":
              return {
                kind: "inventory",
                report: await services.inventory(job.cache),
              };
            case "history":
              return {
                kind: "history",
                report: await services.history(job.cache),
              };
            case "run":
              return {
                kind: "run",
                report: await services.runDetail(job.cache, job.id),
              };
            case "artifact":
              return {
                kind: "artifact",
                report: await services.artifact(job.id, job.cache),
              };
            case "preview":
              return {
                kind: "preview",
                preview: await services.preview(job.id, job.path, job.cache),
              };
            case "upgrade-review":
              return {
                kind: "upgrade-review",
                view: await services.upgradeReview(job.project, job.target, {
                  ...(job.cache ? { cache: job.cache } : {}),
                  keepLocal: job.keepLocal,
                }),
              };
            case "upgrade-apply": {
              // A separate stopper: aborting it asks the engine to halt at a
              // safe boundary but the final result is still delivered.
              const stopper = new AbortController();
              stoppers.current.set(requestId, stopper);
              return {
                kind: "upgrade-apply",
                result: await services.upgradeApply(job.plan, {
                  ...(job.cache ? { cache: job.cache } : {}),
                  signal: stopper.signal,
                  onProgress: (p) =>
                    dispatchRef.current({
                      type: "inspect-progress",
                      requestId,
                      progress: {
                        total: p.total,
                        completed: p.completed,
                        backup: p.backup,
                      },
                    }),
                }),
              };
            }
            case "review-op":
              return {
                kind: "review-op",
                review: await services.review(job.request),
              };
            case "run-op":
              return {
                kind: "run-op",
                result: await services.run(job.request, job.review),
              };
          }
        };
        void call()
          .then(
            (result) => {
              if (!controller.signal.aborted)
                dispatchRef.current({
                  type: "inspect-done",
                  requestId,
                  result,
                });
            },
            (error: unknown) => {
              if (!controller.signal.aborted)
                dispatchRef.current({
                  type: "inspect-failed",
                  requestId,
                  code:
                    error instanceof ProjectError
                      ? error.code
                      : "OPERATION_FAILED",
                  message: clipCells(terminalSafe(messageOf(error)).text, 240),
                  ...(error instanceof ProjectError &&
                  error.code === "UPGRADE_INTERRUPTED"
                    ? { details: interruption(error.details) }
                    : {}),
                });
            },
          )
          .finally(() => {
            controllers.current.delete(requestId);
            stoppers.current.delete(requestId);
          });
      },
      "cancel-upgrade": (effect) => {
        stoppers.current.get(effect.requestId)?.abort();
      },
      "cancel-inspect": (effect) => {
        controllers.current.get(effect.requestId)?.abort();
      },
      "cancel-resolve": (effect) => {
        controllers.current.get(effect.requestId)?.abort();
      },
      "save-plan": (effect) => {
        const { requestId } = effect;
        void (props.savePlan ?? defaultSavePlan)(effect.plan, effect.path).then(
          (path) => dispatchRef.current({ type: "save-done", requestId, path }),
          (error: unknown) =>
            dispatchRef.current({
              type: "save-failed",
              requestId,
              message: clipCells(terminalSafe(messageOf(error)).text, 200),
            }),
        );
      },
      "read-evidence": (effect) => {
        const { requestId } = effect;
        const reader = props.readEvidence ?? assessEvidence;
        // The one place evidence is read; navigation and typing never reach it.
        void reader(effect.draft, effect.draft.execution.cache).then(
          (assessment) =>
            dispatchRef.current({
              type: "evidence-done",
              requestId,
              assessment,
            }),
          (error: unknown) =>
            dispatchRef.current({
              type: "evidence-failed",
              requestId,
              message: clipCells(terminalSafe(messageOf(error)).text, 200),
            }),
        );
      },
      load: (effect) => {
        const { requestId, kind } = effect;
        const loader = props.loadInput ?? defaultLoadInput;
        // The one place a file is read; typing and navigation never reach it.
        void loader(kind, effect.path, effect.draft).then(
          (result) =>
            dispatchRef.current({ type: "load-done", requestId, kind, result }),
          (error: unknown) =>
            dispatchRef.current({
              type: "load-failed",
              requestId,
              kind,
              message: clipCells(terminalSafe(messageOf(error)).text, 240),
            }),
        );
      },
      finish: (effect) => {
        try {
          props.onDone(effect.outcome);
        } finally {
          // The owned Ink instance is released even if the caller throws.
          exit();
        }
      },
    },
  );
  dispatchRef.current = dispatch;
  useEffect(() => {
    const live = controllers.current;
    const active = runs.current;
    const stops = stoppers.current;
    return () => {
      for (const controller of live.values()) controller.abort();
      // Closing the interface asks a running upgrade to stop at a safe boundary.
      for (const stopper of stops.values()) stopper.abort();
      // Closing the interface cancels an attached run through the coordinator.
      for (const run of active.values()) {
        run.stop();
        run.handle.cancel();
      }
    };
  }, []);
  useEffect(() => {
    const resize = () =>
      dispatch({
        type: "resize",
        viewport: { columns: stdout.columns ?? 100, rows: stdout.rows ?? 24 },
      });
    stdout.on("resize", resize);
    return () => {
      stdout.off("resize", resize);
    };
  }, [stdout, dispatch]);
  useInput((input, key) => {
    dispatch({
      type: "key",
      key: {
        input,
        ctrl: key.ctrl,
        meta: key.meta,
        shift: key.shift,
        escape: key.escape,
        return: key.return,
        tab: key.tab,
        backspace: key.backspace,
        delete: key.delete,
        upArrow: key.upArrow,
        downArrow: key.downArrow,
        leftArrow: key.leftArrow,
        rightArrow: key.rightArrow,
        home: key.home,
        end: key.end,
      },
    });
  });
  const layout = selectLayout(state.viewport);
  const palette = paletteFor(state.terminal.color);
  if (layout.mode === "size-help")
    return (
      <Page layout={layout}>
        <SizeHelp viewport={state.viewport} palette={palette} />
      </Page>
    );
  if (state.terminal.screenReader)
    return (
      <Page layout={layout}>
        <LinearScreen state={state} />
      </Page>
    );
  return (
    <Page layout={layout}>
      <Header state={state} palette={palette} />
      {!layout.compact && (
        <Text color={palette.muted}>
          Good defaults. Something you can ship.
        </Text>
      )}
      {state.screen === "review" && state.resolution ? (
        <ListScreen state={state} layout={layout} palette={palette} />
      ) : state.screen === "review" ? (
        <ReviewScreen
          state={state}
          layout={layout}
          palette={palette}
          setupSummary={props.setupSummary}
        />
      ) : state.screen === "shape" ? (
        <ShapeScreen
          state={state}
          layout={layout}
          palette={palette}
          setupSummary={props.setupSummary}
        />
      ) : (
        <ListScreen state={state} layout={layout} palette={palette} />
      )}
      <Box marginTop={layout.compact ? 0 : 1}>
        <Footer state={state} layout={layout} palette={palette} />
      </Box>
    </Page>
  );
}
