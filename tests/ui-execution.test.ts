import { describe, expect, it } from "vitest";
import { plannedPhases } from "../src/application/results.js";
import type { OperationEvent } from "../src/operations/contracts.js";
import { LIMITS } from "../src/operations/limits.js";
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
  visibleLog,
  type LogLine,
} from "../src/ui/execution.js";
import { executionLines, phaseValue } from "../src/ui/execution-detail.js";
import {
  createInitialState,
  createReducer,
  defaultPreviewFor,
  focusedControl,
  controlsFor,
  type Action,
  type KeyInput,
  type UiState,
} from "../src/ui/state.js";
import { loadCatalog } from "../src/domain/catalog.js";
import { DEFAULT_PROFILE } from "../src/domain/profile.js";
import { setupPlan } from "../src/setup/planner.js";
import { draftOf } from "./application-fixture.js";

const runId = "11111111-2222-4333-8444-555555555555";
const event = <T extends OperationEvent["type"]>(
  type: T,
  body: Omit<
    Extract<OperationEvent, { type: T }>,
    "type" | "schemaVersion" | "runId" | "sequence" | "observedAt"
  >,
  at = "2026-10-05T10:00:00.000Z",
): OperationEvent =>
  ({
    schemaVersion: 1,
    runId,
    sequence: 1,
    observedAt: at,
    type,
    ...body,
  }) as unknown as OperationEvent;
const lines = (n: number, phase = "install", prefix = "line"): LogLine[] =>
  Array.from({ length: n }, (_, i) => ({
    phase,
    stream: "stdout" as const,
    text: `${prefix} ${i}`,
  }));

describe("planned phases", () => {
  const plan = (adapter: string, app: string, features: string[] = []) =>
    ({ adapter, profile: { app }, features }) as never;
  it("forecasts the phases each setup path goes through", () => {
    const ids = (p: unknown, install: boolean, verify: boolean) =>
      plannedPhases(p as never, { install, verify }).map((x) => x.id);
    expect(ids(plan("builtin", "cli"), false, false)).toEqual(["publication"]);
    expect(ids(plan("builtin", "cli"), true, false)).toEqual([
      "publication",
      "install",
    ]);
    expect(ids(plan("builtin", "cli"), true, true)).toEqual([
      "publication",
      "install",
      "compatibility",
      "checks",
      "build",
      "cli-runtime",
      "package",
    ]);
    expect(ids(plan("vite", "web"), true, true)).toEqual([
      "creator-install",
      "creator",
      "publication",
      "install",
      "compatibility",
      "checks",
      "build",
      "http",
      "package",
    ]);
    expect(ids(plan("expo", "mobile"), false, false)).toEqual([
      "creator-install",
      "template-download",
      "creator",
      "publication",
    ]);
    expect(ids(plan("expo", "mobile"), true, true)).toContain(
      "expo-compatibility",
    );
    // SSR and auth have no runnable HTTP probe, so none is forecast.
    expect(ids(plan("next", "web"), true, true)).not.toContain("http");
    expect(ids(plan("builtin", "web", ["auth"]), true, true)).not.toContain(
      "http",
    );
  });
});

describe("folding events into observed state", () => {
  const planned = [
    { id: "publication", label: "Publish source files" },
    { id: "install", label: "Install application dependencies" },
  ] as never;
  const start = () =>
    createExecution(
      1,
      planned,
      [{ stage: "browser", status: "unavailable", detail: "x" }],
      Date.parse("2026-10-05T10:00:00.000Z"),
    );
  it("starts every planned phase pending and moves rows only on observed events", () => {
    let v = start();
    expect(v.phases.map((p) => p.status)).toEqual(["pending", "pending"]);
    v = applyEvent(
      v,
      event("operation.started", {
        kind: "generate",
        runtime: { node: "24.0.0", npm: "11.0.0", platform: "x", arch: "y" },
      } as never),
    );
    expect(v.runId).toBe(runId);
    v = applyEvent(
      v,
      event(
        "phase.started",
        { phaseId: "publication", label: "Publish source files" },
        "2026-10-05T10:00:01.000Z",
      ),
    );
    expect(v.phases[0]).toMatchObject({
      status: "running",
      startedAt: Date.parse("2026-10-05T10:00:01.000Z"),
      planned: true,
    });
    expect(v.phases[1]!.status).toBe("pending");
    v = applyEvent(
      v,
      event("phase.finished", {
        phaseId: "publication",
        outcome: "passed",
        exitCode: 0,
        durationMs: 1234,
      }),
    );
    expect(v.phases[0]).toMatchObject({
      status: "passed",
      durationMs: 1234,
      exitCode: 0,
    });
    expect(phaseValue(v.phases[0]!, v.now)).toBe("passed 1.2s");
    v = applyEvent(
      v,
      event("source.published", {
        target: "/p",
        artifactId: "a".repeat(64),
        manifestDigest: "b".repeat(64),
      }),
    );
    expect(v.sourcePublished).toEqual({ target: "/p" });
  });
  it("shows a phase that was not forecast, records uncertainty and never invents a pass", () => {
    let v = start();
    v = applyEvent(
      v,
      event("phase.started", {
        phaseId: "creator",
        label: "Run the official creator",
      }),
    );
    expect(v.phases.at(-1)).toMatchObject({
      id: "creator",
      planned: false,
      status: "running",
    });
    v = applyEvent(
      v,
      event("phase.finished", {
        phaseId: "creator",
        outcome: "cancelled",
        exitCode: null,
        durationMs: 50,
        shutdown: "uncertain",
      }),
    );
    expect(v.phases.at(-1)).toMatchObject({
      status: "cancelled",
      uncertain: true,
    });
    expect(phaseValue(v.phases.at(-1)!, v.now)).toBe(
      "cancelled 50ms (closure not observed)",
    );
    // At the closing event, anything still pending is marked not run.
    v = applyEvent(
      v,
      event("operation.finished", {
        status: {
          source: "failed",
          install: "not-started",
          verification: "not-requested",
        },
        cancelled: true,
      } as never),
    );
    expect(v.phases.filter((p) => p.planned).map((p) => p.status)).toEqual([
      "not-run",
      "not-run",
    ]);
  });
  it("tracks cancellation, retained resources and bounded warnings", () => {
    let v = start();
    v = applyEvent(
      v,
      event("operation.cancelling", { origin: "user", status: "forced" }),
    );
    expect(v.cancelling).toEqual({ origin: "user", status: "forced" });
    const resource = event("resource.allocated", {
      role: "source-staging",
      path: "/tmp/stage",
    });
    v = applyEvent(applyEvent(v, resource), resource);
    expect(v.retained).toEqual([
      { role: "source-staging", path: "/tmp/stage" },
    ]);
    for (let i = 0; i < 40; i++)
      v = applyEvent(
        v,
        event("operation.warning", { code: "line-dropped", detail: `w${i}` }),
      );
    expect(v.warnings).toHaveLength(20);
    expect(v.warnings.at(-1)).toBe("w39");
  });
  it("advances elapsed time only through ticks", () => {
    let v = applyEvent(
      start(),
      event(
        "phase.started",
        { phaseId: "install", label: "Install" },
        "2026-10-05T10:00:00.000Z",
      ),
    );
    expect(phaseValue(v.phases[1]!, v.now)).toBe("running 0ms");
    v = tick(v, v.now + 12_000);
    expect(phaseValue(v.phases[1]!, v.now)).toBe("running 12.0s");
    expect(tick(v, v.now)).toBe(v);
  });
  it("closes out from the settled result: pending becomes not run, a stuck running phase takes the outcome", () => {
    const base = applyEvent(
      start(),
      event("phase.started", { phaseId: "publication", label: "Publish" }),
    );
    const result = {
      status: {
        source: "failed",
        install: "not-started",
        verification: "not-requested",
      },
      cancelled: true,
      retained: [],
      warnings: [],
      commands: [],
    } as never;
    const done = finishExecution(base, result);
    expect(done.phases.map((p) => p.status)).toEqual(["cancelled", "not-run"]);
    expect(
      finishExecution(base, {
        ...(result as object),
        cancelled: false,
      } as never).phases[0]!.status,
    ).toBe("failed");
  });
});

describe("bounded log ring and viewport", () => {
  const view = () => createExecution(1, [], [], 0);
  it("keeps the newest lines within the byte budget and counts what it dropped", () => {
    let v = view();
    for (let i = 0; i < 50; i++)
      v = appendLog(v, lines(20, "install", `batch ${i}`), 2000);
    expect(v.log.bytes).toBeLessThanOrEqual(2000);
    expect(v.log.discarded + v.log.lines.length).toBe(1000);
    expect(v.log.lines.at(-1)!.text).toBe("batch 49 19");
    // The documented UI ring is 256 KiB.
    const big = appendLog(view(), lines(40_000, "install", "x".repeat(60)));
    expect(big.log.bytes).toBeLessThanOrEqual(LIMITS.uiRingBytes);
    expect(big.log.discarded).toBeGreaterThan(0);
    // A single line larger than the budget never empties the ring.
    expect(
      appendLog(
        view(),
        [{ phase: "a", stream: "stdout", text: "y".repeat(5000) }],
        100,
      ).log.lines,
    ).toHaveLength(1);
  });
  it("windows from the live end, scrolls back, holds its place and follows again", () => {
    let v = appendLog(view(), lines(100));
    expect(visibleLog(v, 10)).toMatchObject({ above: 90, below: 0 });
    expect(visibleLog(v, 10).lines.at(-1)!.text).toBe("line 99");
    v = scrollLog(v, 25);
    expect(visibleLog(v, 10)).toMatchObject({ above: 65, below: 25 });
    expect(visibleLog(v, 10).lines.at(-1)!.text).toBe("line 74");
    // New output does not yank a reader who scrolled back.
    v = appendLog(v, lines(5, "install", "new"));
    expect(visibleLog(v, 10).lines.at(-1)!.text).toBe("line 74");
    expect(visibleLog(v, 10).below).toBe(30);
    expect(scrollLog(v, 10_000).logOffset).toBe(v.log.lines.length);
    expect(scrollLog(v, -10_000).logOffset).toBe(0);
    expect(visibleLog(followLog(v), 10).below).toBe(0);
  });
  it("filters by phase without changing the stored log", () => {
    let v = appendLog(view(), [
      ...lines(3, "install", "i"),
      ...lines(2, "build", "b"),
    ]);
    v = selectLogPhase(v, "build");
    expect(visibleLog(v, 10).lines.map((l) => l.text)).toEqual(["b 0", "b 1"]);
    expect(v.log.lines).toHaveLength(5);
    expect(selectLogPhase(v, "build")).toBe(v);
    expect(visibleLog(selectLogPhase(v, "all"), 10).lines).toHaveLength(5);
  });
  it("summarizes what was observed with bounded, text-only content", () => {
    const v = appendLog(
      applyEvent(
        createExecution(
          1,
          [{ id: "publication", label: "Publish" }] as never,
          [{ stage: "browser", status: "unavailable", detail: "d" }],
          0,
        ),
        event("phase.started", { phaseId: "publication", label: "Publish" }),
      ),
      lines(3),
    );
    const summary = summaryOf(v);
    expect(summary).toMatchObject({
      schemaVersion: 1,
      kind: "operation-summary",
      cancelled: false,
    });
    expect(summary.status.source).toBe("not-started");
    expect(summary.phases[0]).toMatchObject({
      id: "publication",
      status: "running",
    });
    expect(summary.unavailable).toEqual([{ stage: "browser", detail: "d" }]);
    expect(summary.log.lines).toEqual([
      "install stdout line 0",
      "install stdout line 1",
      "install stdout line 2",
    ]);
  });
});

// A real plan so reducer paths that fold from it behave as in the program.
const realPlan = await setupPlan(
  { ...DEFAULT_PROFILE, app: "cli", name: "demo" },
  await loadCatalog(),
);
const reduce = createReducer({ previewFor: defaultPreviewFor });
const startState = (): UiState =>
  createInitialState({
    draft: draftOf({ profile: { app: "cli", name: "demo" } }),
    viewport: { columns: 100, rows: 40 },
    terminal: { color: true, screenReader: false },
    previewFor: defaultPreviewFor,
    available: ["shape", "advanced", "setup", "compare", "recipe"],
    resolution: true,
    inlineExecution: true,
    clock: 1000,
  });
const run = (s: UiState, ...actions: Action[]) => actions.reduce(reduce, s);
const press = (
  s: UiState,
  ...keys: (Partial<KeyInput> & { input?: string })[]
) =>
  keys.reduce(
    (a, k) => reduce(a, { type: "key", key: { input: "", ...k } }),
    s,
  );
const running = (): { s: UiState; operationId: number } => {
  let s = press(startState(), { input: "p" });
  const request = s.effects.find((e) => e.type === "resolve") as {
    requestId: number;
  };
  const review = {
    plan: realPlan,
    review: {
      id: "r".repeat(64),
      planId: realPlan.id,
      target: { parent: "/tmp", name: "demo" },
      install: true,
      verify: false,
      offline: false,
      runtime: realPlan.runtime,
    },
    resolution: { snapshot: "bundled", scopeFallback: "none" },
  } as never;
  s = run(s, {
    type: "resolve-done",
    requestId: request.requestId,
    revision: 0,
    planId: realPlan.id,
    review,
  });
  s = press(run(s, { type: "focus-to", control: "create" }), { return: true });
  return {
    s,
    operationId: (s.operation as { operationId: number }).operationId,
  };
};

describe("execution inside the interface", () => {
  it("starts exactly once from the reviewed plan, with forecast phases and a single execute effect", () => {
    const { s, operationId } = running();
    expect(s.operation).toMatchObject({ kind: "running", operationId });
    expect(s.effects.filter((e) => e.type === "execute")).toHaveLength(1);
    expect(s.effects.find((e) => e.type === "execute")).toMatchObject({
      operationId,
      plan: realPlan,
    });
    expect(s.execution!.phases.map((p) => p.id)).toEqual([
      "publication",
      "install",
    ]);
    // A second Enter on the same screen starts nothing more.
    expect(
      press(s, { return: true }).effects.filter((e) => e.type === "execute"),
    ).toHaveLength(1);
    expect(focusedControl(s)?.id).toBe("phase.all");
  });
  it("applies only events and output for the active operation", () => {
    const { s, operationId } = running();
    const started = event("phase.started", {
      phaseId: "publication",
      label: "Publish source files",
    });
    expect(
      run(s, { type: "exec-event", operationId, event: started }).execution!
        .phases[0]!.status,
    ).toBe("running");
    expect(
      run(s, {
        type: "exec-event",
        operationId: operationId + 1,
        event: started,
      }).execution!.phases[0]!.status,
    ).toBe("pending");
    expect(
      run(s, {
        type: "exec-log",
        operationId: operationId + 1,
        lines: lines(3),
      }).execution!.log.lines,
    ).toHaveLength(0);
    expect(
      run(s, { type: "exec-log", operationId, lines: lines(3) }).execution!.log
        .lines,
    ).toHaveLength(3);
  });
  it("shows Cancelling when the engine reports it, and routes Ctrl+C through the coordinator once then again to force", () => {
    const { s, operationId } = running();
    const first = press(s, { ctrl: true, input: "c" });
    expect(first.operation).toEqual({ kind: "cancelling", operationId });
    expect(
      first.effects.filter((e) => e.type === "cancel-execute"),
    ).toHaveLength(1);
    expect(first.outcome).toBeUndefined();
    const second = press(first, { ctrl: true, input: "c" });
    expect(
      second.effects.filter((e) => e.type === "cancel-execute"),
    ).toHaveLength(2);
    // A signal handled by the coordinator also surfaces as cancelling.
    const signalled = run(s, {
      type: "exec-event",
      operationId,
      event: event("operation.cancelling", {
        origin: "signal",
        status: "requested",
      }),
    });
    expect(signalled.operation.kind).toBe("cancelling");
    expect(executionLines(signalled, 10).status.join(" ")).toMatch(
      /Cancelling… .*Ctrl\+C again terminates immediately/,
    );
    // q and Esc never leave a running operation.
    for (const key of [{ input: "q" }, { escape: true }]) {
      const kept = press(s, key);
      expect(kept.outcome).toBeUndefined();
      expect(kept.notice).toMatch(/Ctrl\+C/);
    }
    // Neither navigation nor edits are possible while it owns the screen.
    expect(press(s, { input: "[" }).screen).toBe("review");
    expect(run(s, { type: "navigate", screen: "shape" }).notice).toMatch(
      /owns the screen/,
    );
  });
  it("lands on Exit after the result and leaves with the settled outcome only on Enter, Esc or q", () => {
    const { s, operationId } = running();
    const result = {
      status: {
        source: "published",
        install: "completed",
        verification: "not-requested",
      },
      cancelled: false,
      project: "/tmp/demo",
      retained: [],
      warnings: [],
      commands: ["cd '/tmp/demo'"],
    } as never;
    const done = run(s, {
      type: "execute-finished",
      operationId,
      outcome: "success",
      result,
    });
    expect(done.operation).toMatchObject({
      kind: "terminal-result",
      outcome: "success",
    });
    expect(focusedControl(done)?.id).toBe("exit");
    expect(done.outcome).toBeUndefined();
    for (const key of [{ return: true }, { escape: true }, { input: "q" }]) {
      const left = press(done, key);
      expect(left.outcome).toMatchObject({
        kind: "executed",
        status: "success",
        result: { project: "/tmp/demo" },
      });
    }
    // A late finish for another operation is ignored.
    expect(
      run(s, {
        type: "execute-finished",
        operationId: operationId + 3,
        outcome: "success",
        result,
      }).operation.kind,
    ).toBe("running");
    // Ctrl+C right after a result also just leaves; it cannot restart anything.
    expect(press(done, { ctrl: true, input: "c" }).outcome).toMatchObject({
      kind: "executed",
    });
  });
  it("lets the person inspect phases and scroll the log without touching the run", () => {
    const { s, operationId } = running();
    let v = run(s, {
      type: "exec-log",
      operationId,
      lines: [
        ...lines(60, "publication", "pub"),
        ...lines(60, "install", "ins"),
      ],
    });
    expect(controlsFor("review", v).map((c) => c.id)).toEqual([
      "phase.all",
      "phase.publication",
      "phase.install",
    ]);
    v = press(v, { downArrow: true }); // focus phase.publication
    expect(v.execution!.logPhase).toBe("publication");
    expect(
      visibleLog(v.execution!, 5).lines.every((l) => l.phase === "publication"),
    ).toBe(true);
    const before = v.operation;
    v = press(v, { pageUp: true });
    expect(v.execution!.logOffset).toBeGreaterThan(0);
    v = press(v, { pageDown: true });
    expect(v.execution!.logOffset).toBe(0);
    v = press(v, { pageUp: true }, { pageUp: true });
    v = press(v, { input: "f" });
    expect(v.execution!.logOffset).toBe(0);
    expect(v.operation).toBe(before);
    expect(v.effects.filter((e) => e.type === "cancel-execute")).toEqual([]);
  });
  it("exports only after finishing, only to a typed path, with the observed summary", () => {
    const { s, operationId } = running();
    expect(controlsFor("review", s).some((c) => c.id === "export")).toBe(false);
    const result = {
      status: {
        source: "published",
        install: "failed",
        verification: "not-started",
      },
      cancelled: false,
      project: "/tmp/demo",
      retained: [{ role: "project", path: "/tmp/demo" }],
      warnings: [],
      commands: [],
      error: {
        code: "SETUP_PHASE_FAILED",
        message: "install failed",
        exitCode: 1,
      },
    } as never;
    let v = run(
      s,
      { type: "exec-log", operationId, lines: lines(3) },
      { type: "execute-finished", operationId, outcome: "failed", result },
    );
    v = run(v, { type: "focus-to", control: "export" });
    expect(press(v, { return: true }).notice).toMatch(/Type a file path/);
    v = run(v, { type: "focus-to", control: "export.path" });
    v = press(v, { input: "/tmp/summary file.json" }, { return: true });
    v = press(run(v, { type: "focus-to", control: "export" }), {
      return: true,
    });
    const effect = v.effects.find((e) => e.type === "export-summary") as {
      requestId: number;
      path: string;
      summary: ReturnType<typeof summaryOf>;
    };
    expect(effect.path).toBe("/tmp/summary file.json");
    expect(effect.summary).toMatchObject({
      status: { source: "published", install: "failed" },
      error: { code: "SETUP_PHASE_FAILED" },
    });
    expect(
      run(v, {
        type: "export-done",
        requestId: effect.requestId,
        path: "/tmp/summary file.json",
      }).exportStatus.state,
    ).toBe("saved");
    expect(
      run(v, {
        type: "export-done",
        requestId: effect.requestId + 5,
        path: "x",
      }).exportStatus.state,
    ).toBe("saving");
  });
  it("shows source, install and verification as independent statuses and never a pass for unavailable stages", () => {
    const { s, operationId } = running();
    const lines2 = (result: object) =>
      executionLines(
        run(s, {
          type: "execute-finished",
          operationId,
          outcome: "failed",
          result: result as never,
        }),
        20,
      );
    const base = { cancelled: false, retained: [], warnings: [], commands: [] };
    const a = lines2({
      ...base,
      status: {
        source: "published",
        install: "failed",
        verification: "not-started",
      },
      error: {
        code: "SETUP_PHASE_FAILED",
        message: "npm install failed",
        exitCode: 1,
      },
    });
    expect(a.about).toEqual(
      expect.arrayContaining([
        "Source: ready (manifest written last)",
        "Install: failed",
        "Verification: not started",
        "Error SETUP_PHASE_FAILED: npm install failed",
      ]),
    );
    expect(a.status[0]).toBe("✗ Did not complete.");
    const b = lines2({
      ...base,
      status: {
        source: "failed",
        install: "not-started",
        verification: "not-started",
      },
      cancelled: true,
    });
    expect(b.about).toContain("Source: not ready");
    expect(b.about.join(" ")).not.toMatch(/ready \(manifest/);
    const c = lines2({
      ...base,
      status: {
        source: "published",
        install: "completed",
        verification: "incomplete",
      },
    });
    expect(c.about).toContain(
      "Verification: incomplete (some stages unavailable)",
    );
    expect(c.about.join(" ")).not.toMatch(/Verification: passed/);
  });
});
