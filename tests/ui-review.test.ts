import { describe, expect, it } from "vitest";
import { executeGenerate } from "../src/application/execute.js";
import {
  resolveReview,
  type ResolvedReview,
} from "../src/application/review.js";
import { detailLines } from "../src/ui/detail.js";
import {
  controlsFor,
  createInitialState,
  createReducer,
  defaultPreviewFor,
  focusedControl,
  type Action,
  type Effect,
  type KeyInput,
  type UiState,
} from "../src/ui/state.js";
import { loadCatalog } from "../src/domain/catalog.js";
import { DEFAULT_PROFILE } from "../src/domain/profile.js";
import { setupPlan } from "../src/setup/planner.js";
import { draftOf } from "./application-fixture.js";

const reduce = createReducer({ previewFor: defaultPreviewFor });
const start = (
  sources: Parameters<typeof draftOf>[0] = {},
  resolution = true,
): UiState =>
  createInitialState({
    draft: draftOf({ profile: { app: "cli", name: "demo" }, ...sources }),
    viewport: { columns: 100, rows: 40 },
    terminal: { color: true, screenReader: false },
    previewFor: defaultPreviewFor,
    available: ["shape", "advanced", "setup", "compare", "recipe"],
    resolution,
  });
const press = (
  s: UiState,
  ...keys: (Partial<KeyInput> & { input?: string })[]
) =>
  keys.reduce(
    (a, k) => reduce(a, { type: "key", key: { input: "", ...k } }),
    s,
  );
const run = (s: UiState, ...actions: Action[]) => actions.reduce(reduce, s);
const enter = { return: true };
const esc = { escape: true };
const focus = (s: UiState) => focusedControl(s)?.id;
const effects = (s: UiState, type: Effect["type"]) =>
  s.effects.filter((e) => e.type === type);
const lastResolve = (s: UiState) =>
  effects(s, "resolve").at(-1) as Extract<Effect, { type: "resolve" }>;
// A real plan (so detail text has real data); only its identity is varied per test.
const realPlan = await setupPlan(
  { ...DEFAULT_PROFILE, app: "cli", name: "demo" },
  await loadCatalog(),
);
const fakeReview = (s: UiState, tag = "a"): ResolvedReview => {
  const id = tag.repeat(64).slice(0, 64);
  return {
    plan: { ...realPlan, id, profile: s.draft.profile },
    review: {
      id: "r".repeat(64),
      planId: id,
      target: { parent: "/tmp", name: "demo" },
      install: false,
      verify: false,
      offline: false,
      runtime: realPlan.runtime,
    },
    resolution: { snapshot: "bundled", scopeFallback: "none" },
  } as unknown as ResolvedReview;
};
const resolved = (s: UiState, tag?: string): UiState => {
  const e = lastResolve(s);
  return run(s, {
    type: "resolve-done",
    requestId: e.requestId,
    revision: e.revision,
    planId: "x",
    review: fakeReview(s, tag),
  });
};

describe("review requires an explicit, current resolution", () => {
  it("opens review by starting exactly one resolution, with no effect from navigation or typing", () => {
    let s = start();
    for (const key of [
      { downArrow: true },
      { rightArrow: true },
      { input: "]" },
      { input: "[" },
      { tab: true },
    ])
      s = press(s, key);
    expect(s.effects).toEqual([]);
    s = press(start(), { input: "p" });
    expect(s.screen).toBe("review");
    expect(s.operation.kind).toBe("resolving");
    expect(effects(s, "resolve")).toHaveLength(1);
    expect(lastResolve(s)).toMatchObject({
      revision: 0,
      draft: s.draft,
      refresh: false,
    });
    // A second p, Enter or Tab while resolving starts nothing and cancels nothing.
    const again = press(s, { input: "p" }, enter, enter, { tab: true });
    expect(effects(again, "resolve")).toHaveLength(1);
    expect(effects(again, "cancel-resolve")).toEqual([]);
    expect(again.operation.kind).toBe("resolving");
    expect(press(s, enter).notice).toMatch(/Esc cancels/);
  });
  it("lands on Back after completion, so the Enter that started it cannot create", () => {
    const s = resolved(press(start(), { input: "p" }));
    expect(s.operation.kind).toBe("resolved-review");
    expect(focus(s)).toBe("back");
    // The first Enter after completion goes Back; it never reaches Create.
    const after = press(s, enter);
    expect(after.outcome).toBeUndefined();
    expect(after.effects.filter((e) => e.type === "finish")).toEqual([]);
    expect(after.screen).toBe("shape");
    // Several keystrokes right at completion cannot create either.
    const mashed = press(s, enter, enter, enter);
    expect(mashed.effects.filter((e) => e.type === "finish")).toEqual([]);
  });
  it("creates only from the displayed review, with the identical resolved object", () => {
    let s = resolved(press(start(), { input: "p" }));
    const review = s.resolved!;
    s = run(s, { type: "focus-to", control: "create" });
    s = press(s, enter);
    expect(s.effects.at(-1)).toMatchObject({
      type: "finish",
      outcome: { kind: "submit" },
    });
    const outcome = s.outcome as { resolved?: ResolvedReview };
    expect(outcome.resolved).toBe(review); // not rebuilt, not copied
    // Not resolved: the control does not exist as enabled and the action is refused.
    const idle = { ...start(), screen: "review" as const };
    expect(
      controlsFor("review", idle).find((c) => c.id === "create")?.enabled,
    ).toBe(false);
    const forced = reduce({ ...idle, focus: { review: "create" } } as UiState, {
      type: "enter",
    });
    expect(forced.outcome).toBeUndefined();
    const resolving = press(start(), { input: "p" });
    expect(controlsFor("review", resolving).map((c) => c.id)).toEqual(["back"]);
    expect(
      run(resolving, { type: "focus-to", control: "create" }).notice,
    ).toMatch(/not available/);
  });
  it("refuses Create when a reachable review no longer matches the draft, even past the disabled-control check", () => {
    const base = resolved(press(start(), { input: "p" }));
    const focused = run(base, { type: "focus-to", control: "create" });
    expect(focus(focused)).toBe("create");
    // A review recorded for an older revision (the state an interleaving bug would produce).
    const stale = {
      ...focused,
      draft: {
        ...focused.draft,
        inputRevision: focused.draft.inputRevision + 1,
      },
    } as UiState;
    const refused = press(stale, enter);
    expect(refused.outcome).toBeUndefined();
    expect(refused.effects.filter((e) => e.type === "finish")).toEqual([]);
    expect(refused.notice).toMatch(/Review the resolved plan before creating/);
    // And without any attached review at all.
    const bare = { ...focused, resolved: undefined } as UiState;
    expect(press(bare, enter).outcome).toBeUndefined();
    expect(press(bare, enter).notice).toMatch(/Review the resolved plan/);
  });
  it("invalidates the review on any edit and requires a fresh resolution before Create", () => {
    let s = resolved(press(start(), { input: "p" }));
    s = press(s, esc); // back to shape
    expect(s.operation.kind).toBe("resolved-review"); // unchanged draft keeps it
    // Reopening without edits reuses it: no new request.
    const reopened = press(s, { input: "p" });
    expect(effects(reopened, "resolve")).toHaveLength(1);
    expect(reopened.resolved).toBeDefined();
    // Any edit (requirement, feature, adapter, output, install) discards it.
    for (const edit of [
      (x: UiState) =>
        run(
          x,
          { type: "focus-to", control: "quality" },
          { type: "adjust", direction: 1 },
        ),
      (x: UiState) =>
        run(
          x,
          { type: "navigate", screen: "setup" },
          { type: "focus-to", control: "install" },
          { type: "toggle" },
        ),
      (x: UiState) =>
        run(
          x,
          { type: "navigate", screen: "setup" },
          { type: "focus-to", control: "adapter" },
          { type: "adjust", direction: 1 },
        ),
      (x: UiState) =>
        run(
          x,
          { type: "navigate", screen: "advanced" },
          { type: "focus-to", control: "req.workload" },
          { type: "adjust", direction: 1 },
        ),
    ]) {
      const edited = edit(s);
      expect(edited.operation.kind).toBe("idle");
      expect(edited.resolved).toBeUndefined();
      const again = press(edited, { input: "p" });
      expect(again.operation.kind).toBe("resolving");
      expect(again.outcome).toBeUndefined();
      // A completion for the old request cannot attach to the new draft.
      const old = lastResolve(s);
      const stale = run(again, {
        type: "resolve-done",
        requestId: old.requestId,
        revision: old.revision,
        planId: "old",
        review: fakeReview(s, "o"),
      });
      expect(stale.operation.kind).toBe("resolving");
      expect(stale.resolved).toBeUndefined();
    }
  });
  it("drops a late result after cancel and attaches only the active request", () => {
    let s = press(start(), { input: "p" });
    const first = lastResolve(s);
    s = press(s, esc); // leave: owned work is cancelled
    expect(s.screen).toBe("shape");
    expect(effects(s, "cancel-resolve").at(-1)).toMatchObject({
      requestId: first.requestId,
    });
    expect(s.operation.kind).toBe("idle");
    s = press(s, { input: "p" });
    const second = lastResolve(s);
    expect(second.requestId).not.toBe(first.requestId);
    const late = run(s, {
      type: "resolve-done",
      requestId: first.requestId,
      revision: 0,
      planId: "late",
      review: fakeReview(s, "l"),
    });
    expect(late.operation).toMatchObject({
      kind: "resolving",
      requestId: second.requestId,
    });
    expect(late.resolved).toBeUndefined();
    const live = run(s, {
      type: "resolve-done",
      requestId: second.requestId,
      revision: 0,
      planId: "live",
      review: fakeReview(s, "v"),
    });
    expect(live.resolved?.plan.id).toBe("v".repeat(64));
    // Ctrl+C while resolving cancels the work instead of quitting.
    const cancelled = press(press(start(), { input: "p" }), {
      ctrl: true,
      input: "c",
    });
    expect(cancelled.outcome).toBeUndefined();
    expect(effects(cancelled, "cancel-resolve")).toHaveLength(1);
  });
  it("keeps the draft on failure, shows the code and remedy, and can resolve again", () => {
    let s = press(start(), { input: "p" });
    const { requestId } = lastResolve(s);
    s = run(s, {
      type: "resolve-failed",
      requestId,
      code: "METADATA_UNAVAILABLE",
      message: "No cached metadata for typescript.",
    });
    expect(s.operation).toMatchObject({
      kind: "resolve-failed",
      code: "METADATA_UNAVAILABLE",
    });
    expect(focus(s)).toBe("back");
    const lines = detailLines(s);
    expect(lines.about.join(" ")).toMatch(
      /No cached metadata[\s\S]*Try: Offline mode has no cached metadata/,
    );
    expect(lines.status.join(" ")).toMatch(
      /METADATA_UNAVAILABLE.*choices are kept/,
    );
    expect(controlsFor("review", s).map((c) => c.id)).toEqual([
      "back",
      "retry",
    ]);
    const before = s.draft;
    const retry = press(run(s, { type: "focus-to", control: "retry" }), enter);
    expect(retry.draft).toBe(before);
    expect(retry.operation.kind).toBe("resolving");
    expect(effects(retry, "resolve")).toHaveLength(2);
    expect(press(s, enter).screen).toBe("shape"); // Back
  });
  it("offers Refresh only on the fresh channel online and never as a promotion", () => {
    const fresh = start({ channel: "fresh" });
    let s = resolved(press(fresh, { input: "p" }));
    expect(
      controlsFor("review", s).find((c) => c.id === "refresh")?.enabled,
    ).toBe(true);
    s = press(run(s, { type: "focus-to", control: "refresh" }), enter);
    expect(lastResolve(s)).toMatchObject({ refresh: true });
    expect(s.resolved).toBeUndefined();
    const verified = resolved(press(start(), { input: "p" }));
    expect(
      controlsFor("review", verified).find((c) => c.id === "refresh")?.enabled,
    ).toBe(false);
    expect(
      run(verified, { type: "resolve-start", refresh: true }).operation.kind,
    ).toBe("resolving");
    const offline = resolved(
      press(start({ channel: "fresh", offline: true }), { input: "p" }),
    );
    expect(
      controlsFor("review", offline).find((c) => c.id === "refresh")?.enabled,
    ).toBe(false);
  });
  it("saves the exact resolved plan on request only, gated by request id", () => {
    let s = resolved(press(start(), { input: "p" }));
    expect(controlsFor("review", s).find((c) => c.id === "save")?.enabled).toBe(
      true,
    );
    s = run(s, { type: "focus-to", control: "save" });
    expect(press(s, enter).notice).toMatch(/Type a file path/);
    expect(
      press(s, enter).effects.filter((e) => e.type === "save-plan"),
    ).toEqual([]);
    s = run(s, { type: "focus-to", control: "review.savePath" });
    s = press(s, { input: "/tmp/my plan.json" }, enter);
    expect(s.inputPaths["review.savePath"]).toBe("/tmp/my plan.json");
    expect(effects(s, "save-plan")).toEqual([]); // typing saved nothing
    s = press(run(s, { type: "focus-to", control: "save" }), enter);
    const save = effects(s, "save-plan")[0] as Extract<
      Effect,
      { type: "save-plan" }
    >;
    expect(save).toMatchObject({ path: "/tmp/my plan.json" });
    expect(save.plan).toBe(s.resolved!.plan);
    expect(
      press(s, enter).effects.filter((e) => e.type === "save-plan"),
    ).toHaveLength(1);
    expect(
      run(s, { type: "save-done", requestId: save.requestId + 3, path: "x" })
        .save.state,
    ).toBe("saving");
    const done = run(s, {
      type: "save-done",
      requestId: save.requestId,
      path: "/tmp/my plan.json",
    });
    expect(done.save).toEqual({ state: "saved", message: "/tmp/my plan.json" });
    expect(detailLines(done).status.join(" ")).toMatch(
      /Saved plan to \/tmp\/my plan\.json/,
    );
    const failed = run(s, {
      type: "save-failed",
      requestId: save.requestId,
      message: "already exists",
    });
    expect(detailLines(failed).status.join(" ")).toMatch(
      /Not saved: already exists/,
    );
    // An edit clears the save status and the review.
    expect(
      run(
        done,
        { type: "navigate", screen: "shape" },
        { type: "focus-to", control: "quality" },
        { type: "adjust", direction: 1 },
      ).save.state,
    ).toBe("idle");
  });
  it("bounds progress and accepts it only for the active request", () => {
    let s = press(start(), { input: "p" });
    const { requestId } = lastResolve(s);
    for (let i = 0; i < 30; i++)
      s = run(s, {
        type: "resolve-progress",
        requestId,
        message: `Resolve package-${i}`,
      });
    expect(s.resolveProgress).toHaveLength(8);
    expect(s.resolveProgress.at(-1)).toBe("Resolve package-29");
    expect(
      run(s, {
        type: "resolve-progress",
        requestId: requestId + 1,
        message: "foreign",
      }).resolveProgress,
    ).toEqual(s.resolveProgress);
    expect(detailLines(s).about.join(" ")).toMatch(
      /no creator runs, nothing is installed and no files are created/,
    );
  });
  it("keeps the legacy immediate review when no resolver is configured", () => {
    let s = press(start({}, false), { input: "p" });
    expect(s.screen).toBe("review");
    expect(s.operation.kind).toBe("idle");
    expect(s.effects).toEqual([]);
    s = press(s, enter);
    expect(s.effects.at(-1)).toMatchObject({
      type: "finish",
      outcome: { kind: "submit" },
    });
    expect((s.outcome as { resolved?: unknown }).resolved).toBeUndefined();
  });
  it("shows the frozen plan from its records, not the mutable draft", async () => {
    const draft = draftOf({ profile: { app: "cli", name: "demo" } });
    const real = await resolveReview(draft, {}).catch(() => undefined);
    void executeGenerate;
    if (!real) return; // environment without npm: covered by the Ink tests with a fake npm
    let s = resolved(press(start(), { input: "p" }));
    s = {
      ...s,
      resolved: real,
      operation: {
        kind: "resolved-review",
        requestId: 1,
        revision: 0,
        planId: real.plan.id,
      },
    };
    const text = detailLines(s).about.join(" ");
    expect(text).toContain(real.plan.id.slice(0, 12));
    expect(text).toContain(real.review.id.slice(0, 12));
    expect(text).toMatch(
      /No creator: the built-in source renderer runs offline/,
    );
    expect(text).toMatch(/File inventory: \d+ files, known now/);
    expect(text).toMatch(/bundled unverified/);
  });
});
