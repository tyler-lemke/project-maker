import { describe, expect, it } from "vitest";
import type {
  ArtifactOpReview,
  ArtifactReport,
  DoctorReport,
  InventoryReport,
} from "../src/application/inspection.js";
import {
  controlsFor,
  createInitialState,
  createReducer,
  defaultPreviewFor,
  focusedControl,
  type Action,
  type UiState,
} from "../src/ui/state.js";
import { draftOf } from "./application-fixture.js";

const reduce = createReducer({ previewFor: defaultPreviewFor });
const run = (s: UiState, ...actions: Action[]) => actions.reduce(reduce, s);
const press = (s: UiState, ...keys: Record<string, unknown>[]) =>
  keys.reduce(
    (a, k) => reduce(a, { type: "key", key: { input: "", ...k } } as Action),
    s,
  );
const start = (): UiState =>
  createInitialState({
    draft: draftOf({ profile: { app: "cli", name: "demo" } }),
    viewport: { columns: 110, rows: 40 },
    terminal: { color: true, screenReader: false },
    previewFor: defaultPreviewFor,
    available: ["shape", "advanced", "setup", "compare", "recipe", "inspect"],
    resolution: true,
    inlineExecution: true,
    clock: 1,
  });
const onInspect = (): UiState =>
  run(start(), { type: "navigate", screen: "inspect" });
const effects = (s: UiState, type: string) =>
  s.effects.filter((e) => e.type === type);
const id64 = "a".repeat(64);
const doctor: DoctorReport = {
  ready: true,
  nativeExecution: "not performed",
  scope: { output: "/x" },
  checks: [
    {
      name: "Node.js",
      required: true,
      status: "ready",
      detail: "v24",
      repair: "",
    },
  ],
};
const inventory: InventoryReport = {
  root: "/c",
  artifacts: [
    {
      id: id64,
      recipe: "cli-ts",
      lockCaptured: true,
      createdAt: "2026-10-05T00:00:00.000Z",
      bytes: 10,
    },
  ],
  blobBytes: 10,
  corrupt: [],
  dependencies: "not assessed",
};
const artifact: ArtifactReport = {
  id: id64,
  recipe: "cli-ts",
  adapter: "builtin",
  app: "cli",
  name: "demo",
  planId: "b".repeat(64),
  createdAt: "2026-10-05T00:00:00.000Z",
  lockCaptured: true,
  lockDigest: "c".repeat(64),
  generatorVersion: "0.2.0",
  files: [
    {
      path: "package.json",
      bytes: 5,
      sha256: "d".repeat(64),
      executable: false,
      blob: "present",
    },
  ],
  bytes: 5,
  evidence: { status: "none", label: "none", detail: "none", stages: [] },
};
const requestOf = (s: UiState, type: string) =>
  effects(s, type).at(-1) as unknown as {
    requestId: number;
    job: { kind: string } & Record<string, unknown>;
  };
const loaded = (): UiState => {
  let s = press(onInspect(), { return: true }); // not focused on inventory yet
  s = run(
    s,
    { type: "focus-to", control: "inspect.inventory" },
    { type: "enter" },
  );
  const inv = requestOf(s, "inspect");
  s = run(s, {
    type: "inspect-done",
    requestId: inv.requestId,
    result: { kind: "inventory", report: inventory },
  });
  s = run(
    s,
    { type: "focus-to", control: `artifact.${id64}` },
    { type: "enter" },
  );
  const art = requestOf(s, "inspect");
  return run(s, {
    type: "inspect-done",
    requestId: art.requestId,
    result: { kind: "artifact", report: artifact },
  });
};

describe("the inspect screen starts nothing by itself", () => {
  it("entering, cycling, typing paths and re-rendering request no effect", () => {
    let s = onInspect();
    expect(s.screen).toBe("inspect");
    expect(focusedControl(s)?.id).toBe("inspect.diagnose");
    expect(s.effects).toEqual([]);
    s = run(
      s,
      { type: "focus-to", control: "inspect.inventory" },
      { type: "resize", viewport: { columns: 80, rows: 24 } },
    );
    expect(s.effects).toEqual([]);
    const l = loaded();
    const typed = press(
      run(l, { type: "focus-to", control: "inspect.exportPath" }),
      { input: "/tmp/new place" },
    );
    expect(effects(typed, "inspect")).toHaveLength(
      effects(l, "inspect").length,
    );
    expect(typed.inspect.mode).toBe("browse");
  });
  it("a read runs once, is single-flight and drops a result for another request", () => {
    let s = run(onInspect(), { type: "enter" });
    const first = requestOf(s, "inspect");
    expect(first.job.kind).toBe("doctor");
    expect(s.inspect.doctor.state).toBe("loading");
    s = run(s, { type: "enter" }, { type: "enter" });
    expect(effects(s, "inspect")).toHaveLength(1);
    expect(s.notice).toMatch(/still running/);
    expect(
      run(s, {
        type: "inspect-done",
        requestId: first.requestId + 9,
        result: { kind: "doctor", report: doctor },
      }).inspect.doctor.state,
    ).toBe("loading");
    s = run(s, {
      type: "inspect-done",
      requestId: first.requestId,
      result: { kind: "doctor", report: doctor },
    });
    expect(s.inspect.doctor).toMatchObject({ state: "ready" });
    expect(s.inspect.active).toBeUndefined();
    // A failure keeps its code and clears the single-flight latch.
    s = run(s, { type: "enter" });
    const second = requestOf(s, "inspect");
    s = run(s, {
      type: "inspect-failed",
      requestId: second.requestId,
      code: "X",
      message: "m",
    });
    expect(s.inspect.doctor).toMatchObject({ state: "error", code: "X" });
  });
  it("uses the frozen plan only while the resolved review is current", () => {
    const plain = requestOf(run(onInspect(), { type: "enter" }), "inspect");
    expect(plain.job.plan).toBeUndefined();
    const withPlan = {
      ...onInspect(),
      operation: { kind: "resolved-review", revision: 0, planId: "p" },
      resolved: { plan: { id: "p" } },
    } as unknown as UiState;
    expect(
      requestOf(run(withPlan, { type: "enter" }), "inspect").job.plan,
    ).toEqual({ id: "p" });
    const stale = {
      ...withPlan,
      operation: { kind: "resolved-review", revision: 7, planId: "p" },
    } as unknown as UiState;
    expect(
      requestOf(run(stale, { type: "enter" }), "inspect").job.plan,
    ).toBeUndefined();
  });
  it("Esc stops an in-flight read, shows it as not read and drops its late result", () => {
    let s = run(onInspect(), { type: "enter" });
    const { requestId } = requestOf(s, "inspect");
    s = run(s, { type: "escape" });
    expect(effects(s, "cancel-inspect")).toHaveLength(1);
    expect(s.inspect.doctor.state).toBe("idle");
    expect(s.screen).toBe("inspect");
    s = run(s, {
      type: "inspect-done",
      requestId,
      result: { kind: "doctor", report: doctor },
    });
    expect(s.inspect.doctor.state).toBe("idle");
    // Leaving the screen also stops a read.
    const again = run(onInspect(), { type: "enter" });
    expect(
      effects(
        run(again, { type: "navigate", screen: "shape" }),
        "cancel-inspect",
      ),
    ).toHaveLength(1);
  });
  it("an edit ends diagnostics; a different cache ends everything read from the old one", () => {
    let s = loaded();
    s = run(
      s,
      { type: "focus-to", control: "inspect.diagnose" },
      { type: "enter" },
    );
    const id = requestOf(s, "inspect").requestId;
    s = run(s, {
      type: "inspect-done",
      requestId: id,
      result: { kind: "doctor", report: doctor },
    });
    expect(s.inspect.doctor.state).toBe("ready");
    const edited = { ...s, screen: "shape" } as UiState;
    const afterEdit = run(
      edited,
      { type: "focus-to", control: "quality" },
      { type: "adjust", direction: 1 },
    );
    expect(afterEdit.inspect.doctor.state).toBe("idle");
    expect(afterEdit.inspect.inventory.state).toBe("ready");
    const moved = run(
      { ...s, screen: "setup" } as UiState,
      { type: "focus-to", control: "cache" },
      { type: "type", text: "/elsewhere" },
      { type: "enter" },
    );
    expect(moved.draft.execution.cache).toBe("/elsewhere");
    expect(moved.inspect.inventory.state).toBe("idle");
    expect(moved.inspect.artifact.state).toBe("idle");
    expect(moved.inspect.selected).toBeUndefined();
  });
});

describe("artifacts and reviewed export/replay", () => {
  it("lists artifacts after an inventory and file rows after the artifact is read", () => {
    const s = loaded();
    const ids = controlsFor("inspect", s).map((c) => c.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "inspect.inventory",
        `artifact.${id64}`,
        "inspect.exportPath",
        "inspect.export",
        "inspect.replay",
        "file.0",
      ]),
    );
    const job = requestOf(
      run(s, { type: "focus-to", control: "file.0" }, { type: "enter" }),
      "inspect",
    ).job;
    expect(job).toMatchObject({
      kind: "preview",
      id: id64,
      path: "package.json",
    });
  });
  it("review needs a typed path, writes nothing, lands on Back and only Create writes, once", () => {
    let s = run(
      loaded(),
      { type: "focus-to", control: "inspect.export" },
      { type: "enter" },
    );
    expect(s.notice).toMatch(/Type a new destination/);
    s = run(s, { type: "focus-to", control: "inspect.exportPath" });
    s = press(s, { input: "/tmp/out dir/copy" }, { return: true });
    s = run(
      s,
      { type: "focus-to", control: "inspect.export" },
      { type: "enter" },
    );
    const reviewJob = requestOf(s, "inspect");
    expect(reviewJob.job).toMatchObject({
      kind: "review-op",
      request: { kind: "export", id: id64, destination: "/tmp/out dir/copy" },
    });
    expect(s.inspect.mode).toBe("reviewing");
    expect(
      effects(s, "inspect").filter(
        (e) => (e as never as { job: { kind: string } }).job.kind === "run-op",
      ),
    ).toEqual([]);
    const review: ArtifactOpReview = {
      kind: "export",
      artifactId: id64,
      lockCaptured: true,
      fileCount: 1,
      executableCount: 0,
      bytes: 5,
      capturedName: "demo",
      destination: "/tmp/out dir/copy",
    };
    s = run(s, {
      type: "inspect-done",
      requestId: reviewJob.requestId,
      result: { kind: "review-op", review },
    });
    expect(s.inspect.mode).toBe("confirm");
    expect(focusedControl(s)?.id).toBe("inspect.back");
    // Enter on Back leaves without writing.
    expect(press(s, { return: true }).inspect.mode).toBe("browse");
    expect(press(s, { escape: true }).inspect.mode).toBe("browse");
    s = run(
      s,
      { type: "focus-to", control: "inspect.confirm" },
      { type: "enter" },
    );
    expect(s.inspect.mode).toBe("running");
    expect(requestOf(s, "inspect").job.kind).toBe("run-op");
    const writes = effects(s, "inspect").filter(
      (e) => (e as never as { job: { kind: string } }).job.kind === "run-op",
    );
    s = run(s, { type: "enter" }, { type: "enter" });
    expect(
      effects(s, "inspect").filter(
        (e) => (e as never as { job: { kind: string } }).job.kind === "run-op",
      ),
    ).toHaveLength(writes.length);
    // While writing nothing can leave, edit or cancel.
    expect(run(s, { type: "navigate", screen: "shape" }).screen).toBe(
      "inspect",
    );
    expect(run(s, { type: "escape" }).inspect.mode).toBe("running");
    expect(
      run(s, { type: "cancel", source: "ctrl-c" }).outcome,
    ).toBeUndefined();
    const writeId = (writes.at(-1) as unknown as { requestId: number })
      .requestId;
    const done = run(s, {
      type: "inspect-done",
      requestId: writeId,
      result: {
        kind: "run-op",
        result: {
          kind: "export",
          path: "/tmp/out dir/copy",
          runId: "r",
          artifactId: id64,
          lockCaptured: true,
        },
      },
    });
    expect(done.inspect.mode).toBe("result");
    expect(press(done, { return: true }).inspect.mode).toBe("browse");
  });
  it("a collision disables Create, and a failed write shows its code", () => {
    let s = run(
      loaded(),
      { type: "focus-to", control: "inspect.replay" },
      { type: "enter" },
    );
    expect(requestOf(s, "inspect").job).toMatchObject({
      kind: "review-op",
      request: { kind: "replay", id: id64 },
    });
    const review: ArtifactOpReview = {
      kind: "replay",
      artifactId: id64,
      lockCaptured: true,
      fileCount: 1,
      executableCount: 0,
      bytes: 5,
      capturedName: "demo",
      destination: "/x/demo",
      collision: { code: "DESTINATION_EXISTS", message: "exists" },
    };
    s = run(s, {
      type: "inspect-done",
      requestId: requestOf(s, "inspect").requestId,
      result: { kind: "review-op", review },
    });
    expect(
      controlsFor("inspect", s).find((c) => c.id === "inspect.confirm")
        ?.enabled,
    ).toBe(false);
    expect(
      run(s, { type: "focus-to", control: "inspect.confirm" }).notice,
    ).toMatch(/not available/);
    // A review that fails returns to browsing with the reason; nothing was written.
    const again = run(
      loaded(),
      { type: "focus-to", control: "inspect.replay" },
      { type: "enter" },
    );
    const failed = run(again, {
      type: "inspect-failed",
      requestId: requestOf(again, "inspect").requestId,
      code: "ARTIFACT_UNAVAILABLE",
      message: "gone",
    });
    expect(failed.inspect).toMatchObject({
      mode: "browse",
      outcome: { ok: false, code: "ARTIFACT_UNAVAILABLE" },
    });
    expect(focusedControl(failed)).toBeDefined();
  });
});

describe("operation history rows", () => {
  const runId = "11111111-2222-4333-8444-555555555555";
  const history = {
    runs: [
      {
        schemaVersion: 1 as const,
        runId,
        variant: "generate" as const,
        state: "complete" as const,
        declared: {
          source: "published" as const,
          install: "not-requested" as const,
          verification: "not-requested" as const,
        },
        cancelled: false,
        problems: [],
      },
    ],
    skipped: 0,
    truncated: false,
  };
  it("reads history and one run only on Enter, one request at a time, hiding the artifact rows", () => {
    let s = run(onInspect(), { type: "focus-to", control: "inspect.history" });
    expect(s.effects).toEqual([]);
    s = run(s, { type: "enter" });
    const first = requestOf(s, "inspect");
    expect(first.job.kind).toBe("history");
    expect(s.inspect.view).toBe("history");
    s = run(s, {
      type: "inspect-done",
      requestId: first.requestId,
      result: { kind: "history", report: history },
    });
    expect(controlsFor("inspect", s).map((c) => c.id)).toContain(
      `run.${runId}`,
    );
    s = run(
      s,
      { type: "focus-to", control: `run.${runId}` },
      { type: "enter" },
    );
    const second = requestOf(s, "inspect");
    expect(second.job).toMatchObject({ kind: "run", id: runId });
    expect(run(s, { type: "enter" }).notice).toMatch(/still running/);
    expect(effects(run(s, { type: "enter" }), "inspect")).toHaveLength(
      effects(s, "inspect").length,
    );
    s = run(s, {
      type: "inspect-failed",
      requestId: second.requestId,
      code: "RUN_NOT_FOUND",
      message: "gone",
    });
    expect(s.inspect.run).toMatchObject({
      state: "error",
      code: "RUN_NOT_FOUND",
    });
    expect(focusedControl(s)?.id).toBe(`run.${runId}`);
    // Switching back to the cache hides run rows and shows artifact rows again.
    const cache = loaded();
    expect(
      controlsFor("inspect", cache).some((c) => c.id.startsWith("run.")),
    ).toBe(false);
  });
  it("a different cache folder ends the history", () => {
    let s = run(
      onInspect(),
      { type: "focus-to", control: "inspect.history" },
      { type: "enter" },
    );
    s = run(s, {
      type: "inspect-done",
      requestId: requestOf(s, "inspect").requestId,
      result: { kind: "history", report: history },
    });
    const moved = run(
      { ...s, screen: "setup" } as UiState,
      { type: "focus-to", control: "cache" },
      { type: "type", text: "/elsewhere" },
      { type: "enter" },
    );
    expect(moved.inspect.history.state).toBe("idle");
    expect(moved.inspect.run.state).toBe("idle");
  });
});

describe("managed upgrade view", () => {
  const sha = (c: string) => c.repeat(64);
  const plan = (over: Record<string, unknown> = {}) =>
    ({
      schemaVersion: 1,
      kind: "managed-upgrade",
      id: sha("1"),
      project: "/p",
      baseline: sha("2"),
      target: id64,
      marker: sha("3"),
      state: null,
      keepLocal: [],
      blockers: [],
      changes: [],
      ...over,
    }) as never;
  const view = (over: Record<string, unknown> = {}) => {
    const rows = [
      {
        path: "a.ts",
        action: "write" as const,
        explicitKeep: false,
        base: sha("a"),
        before: sha("a"),
        after: sha("b"),
      },
      {
        path: "c.ts",
        action: "conflict" as const,
        explicitKeep: false,
        base: sha("c"),
        before: sha("d"),
        after: sha("e"),
      },
    ];
    return {
      plan: plan(),
      counts: { write: 1, remove: 0, keep: 0, conflict: 1 },
      blockers: [],
      conflicts: ["c.ts"],
      canApply: false,
      rows,
      unchanged: 3,
      ...over,
    } as never;
  };
  const toReview = (v = view()): UiState => {
    let s = loaded();
    s = run(
      s,
      { type: "focus-to", control: "inspect.upgrade" },
      { type: "enter" },
    );
    expect(s.notice).toMatch(/Type the project folder/);
    s = run(s, { type: "focus-to", control: "inspect.upgradeProject" });
    s = press(s, { input: "/my project" }, { return: true });
    s = run(
      s,
      { type: "focus-to", control: "inspect.upgrade" },
      { type: "enter" },
    );
    const job = requestOf(s, "inspect");
    expect(job.job).toMatchObject({
      kind: "upgrade-review",
      project: "/my project",
      target: id64,
      keepLocal: [],
    });
    expect(s.inspect.mode).toBe("upgrade");
    return run(s, {
      type: "inspect-done",
      requestId: job.requestId,
      result: { kind: "upgrade-review", view: v },
    });
  };
  it("a blocked or conflicted review cannot be applied, and nothing writes until Apply", () => {
    const s = toReview();
    const ids = controlsFor("inspect", s).map((c) => [c.id, c.enabled]);
    expect(ids[0]).toEqual(["up.back", true]);
    expect(ids).toContainEqual(["up.apply", false]);
    expect(focusedControl(s)?.id).toBe("up.back");
    expect(run(s, { type: "focus-to", control: "up.apply" }).notice).toMatch(
      /not available/,
    );
    expect(
      effects(s, "inspect").map(
        (e) => (e as never as { job: { kind: string } }).job.kind,
      ),
    ).not.toContain("upgrade-apply");
    const blocked = toReview(
      view({
        blockers: [
          "Database migration changes require a reviewed migration procedure.",
        ],
        canApply: false,
        conflicts: [],
      }),
    );
    expect(
      controlsFor("inspect", blocked).find((c) => c.id === "up.apply")?.enabled,
    ).toBe(false);
  });
  it("keep-local calls the engine again, shows the new review, and Apply returns only when it can run", () => {
    let s = toReview();
    s = run(
      s,
      { type: "focus-to", control: "up.file.c.ts" },
      { type: "enter" },
    );
    const rebuild = requestOf(s, "inspect");
    expect(rebuild.job).toMatchObject({
      kind: "upgrade-review",
      keepLocal: ["c.ts"],
    });
    // While the engine rebuilds, Apply is not offered.
    expect(controlsFor("inspect", s).map((c) => c.id)).not.toContain(
      "up.apply",
    );
    const next = view({
      plan: plan({ id: sha("9"), keepLocal: ["c.ts"] }),
      canApply: true,
      conflicts: [],
      counts: { write: 1, remove: 0, keep: 1, conflict: 0 },
      rows: [
        {
          path: "a.ts",
          action: "write",
          explicitKeep: false,
          base: null,
          before: null,
          after: sha("b"),
        },
        {
          path: "c.ts",
          action: "keep",
          explicitKeep: true,
          base: null,
          before: null,
          after: null,
        },
      ],
    });
    s = run(s, {
      type: "inspect-done",
      requestId: rebuild.requestId,
      result: { kind: "upgrade-review", view: next },
    });
    expect(
      controlsFor("inspect", s).find((c) => c.id === "up.apply")?.enabled,
    ).toBe(true);
    expect(s.inspect.upgrade?.keepLocal).toEqual(["c.ts"]);
    // Toggling again removes the choice, again through the engine.
    const off = run(
      s,
      { type: "focus-to", control: "up.file.c.ts" },
      { type: "enter" },
    );
    expect(requestOf(off, "inspect").job).toMatchObject({ keepLocal: [] });
  });
  it("applies once, owns the screen while running, stops cooperatively once and reports what completed", () => {
    let s = toReview(
      view({
        plan: plan({ id: sha("9") }),
        canApply: true,
        conflicts: [],
        rows: [
          {
            path: "a.ts",
            action: "write",
            explicitKeep: false,
            base: null,
            before: null,
            after: sha("b"),
          },
        ],
      }),
    );
    s = run(s, { type: "focus-to", control: "up.apply" }, { type: "enter" });
    const apply = requestOf(s, "inspect");
    expect(apply.job.kind).toBe("upgrade-apply");
    expect(s.inspect.mode).toBe("upgrading");
    s = run(s, { type: "enter" }, { type: "enter" });
    expect(
      effects(s, "inspect").filter(
        (e) =>
          (e as never as { job: { kind: string } }).job.kind ===
          "upgrade-apply",
      ),
    ).toHaveLength(1);
    expect(run(s, { type: "navigate", screen: "shape" }).screen).toBe(
      "inspect",
    );
    s = run(s, {
      type: "inspect-progress",
      requestId: apply.requestId,
      progress: {
        total: 3,
        completed: ["a.ts"],
        backup: "/p/.project-maker/upgrade-x",
      },
    });
    expect(s.inspect.progress).toMatchObject({ total: 3, completed: ["a.ts"] });
    expect(
      run(s, {
        type: "inspect-progress",
        requestId: apply.requestId + 1,
        progress: { total: 9, completed: [] },
      }).inspect.progress?.total,
    ).toBe(3);
    const stopped = press(s, { escape: true });
    expect(effects(stopped, "cancel-upgrade")).toHaveLength(1);
    expect(stopped.inspect.stopRequested).toBe(true);
    expect(stopped.inspect.active).toBeDefined(); // still waiting for the engine's real result
    const again = press(stopped, { ctrl: true, input: "c" });
    expect(effects(again, "cancel-upgrade")).toHaveLength(1);
    expect(again.notice).toMatch(/Already stopping/);
    expect(again.outcome).toBeUndefined();
    const failed = run(again, {
      type: "inspect-failed",
      requestId: apply.requestId,
      code: "UPGRADE_INTERRUPTED",
      message: "stopped",
      details: {
        completed: ["a.ts"],
        backup: "/p/.project-maker/upgrade-x",
        cancelled: true,
      },
    });
    expect(failed.inspect.mode).toBe("upgraded");
    expect(failed.inspect.upgradeOutcome).toMatchObject({
      ok: false,
      completed: ["a.ts"],
      cancelled: true,
      backup: "/p/.project-maker/upgrade-x",
    });
    expect(press(failed, { return: true }).inspect.mode).toBe("browse");
  });
  it("Esc from a review goes back without applying and cancels a review still being built", () => {
    const s = toReview();
    expect(press(s, { escape: true }).inspect.mode).toBe("browse");
    let building = run(loaded(), {
      type: "focus-to",
      control: "inspect.upgradeProject",
    });
    building = press(building, { input: "/x" }, { return: true });
    building = run(
      building,
      { type: "focus-to", control: "inspect.upgrade" },
      { type: "enter" },
    );
    const out = press(building, { escape: true });
    expect(effects(out, "cancel-inspect")).toHaveLength(1);
    expect(out.inspect.mode).toBe("browse");
  });
});
