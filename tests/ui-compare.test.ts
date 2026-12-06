import { describe, expect, it } from "vitest";
import { alternativesFor } from "../src/application/alternatives.js";
import type { EvidenceAssessment } from "../src/application/evidence.js";
import { detailLines } from "../src/ui/detail.js";
import {
  controlsFor,
  createInitialState,
  createReducer,
  defaultPreviewFor,
  focusedControl,
  type Action,
  type KeyInput,
  type UiState,
} from "../src/ui/state.js";
import { draftOf } from "./application-fixture.js";

const reduce = createReducer({ previewFor: defaultPreviewFor });
const start = (
  sources: Parameters<typeof draftOf>[0] = {},
  viewport = { columns: 100, rows: 40 },
): UiState =>
  createInitialState({
    draft: draftOf(sources),
    viewport,
    terminal: { color: true, screenReader: false },
    previewFor: defaultPreviewFor,
    available: ["shape", "advanced", "setup", "compare", "recipe"],
  });
const press = (
  state: UiState,
  ...keys: (Partial<KeyInput> & { input?: string })[]
) =>
  keys.reduce(
    (s, k) => reduce(s, { type: "key", key: { input: "", ...k } }),
    state,
  );
const run = (state: UiState, ...actions: Action[]) =>
  actions.reduce(reduce, state);
const open = (s: UiState, screen: "compare" | "recipe") =>
  run(s, { type: "navigate", screen });
const focus = (s: UiState) => focusedControl(s)?.id;
const enter = { return: true };

describe("compare screen", () => {
  it("offers exactly the choices headless compare produces, in the same order", () => {
    for (const sources of [
      { profile: { app: "web" as const } },
      {
        profile: {
          app: "api" as const,
          architecture: "microservices" as const,
        },
      },
      { profile: { app: "mobile" as const } },
      { profile: { app: "web" as const, quality: 10 }, policies: [] },
    ]) {
      const s = open(start(sources), "compare");
      const independent = alternativesFor(draftOf(sources));
      expect(
        controlsFor("compare", s)
          .filter((c) => c.enabled)
          .map((c) => c.id),
      ).toEqual(independent.alternatives.map((a) => `alt.${a.id}`));
      expect(s.alternatives).toEqual(independent);
    }
  });
  it("selecting a choice changes only the requested patch and keeps every other part of the draft", () => {
    let s = start({
      profile: { app: "web", quality: 70, teamSize: 4 },
      explicitRequirements: { workload: "batch", concurrency: 250 },
      features: ["jobs"],
      adapter: "vite",
      channel: "fresh",
    });
    s = open(s, "compare");
    const before = s.draft;
    const modular = s.alternatives.alternatives.find(
      (a) => a.id === "architecture:modular",
    )!;
    s = run(s, { type: "focus-to", control: "alt.architecture:modular" });
    s = press(s, enter);
    const after = s.draft;
    expect(after.profile).toEqual({
      ...before.profile,
      architecture: "modular",
    });
    expect(modular.patch).toEqual({ profile: { architecture: "modular" } });
    for (const key of [
      "requirements",
      "features",
      "adapter",
      "channel",
      "offline",
      "catalog",
      "policies",
      "execution",
      "provenance",
    ] as const)
      expect(after[key], key).toEqual(before[key]);
    expect(after.inputRevision).toBe(before.inputRevision + 1);
    expect(
      s.preview.status === "valid" && s.preview.recommendation.recipe,
    ).toBe("web-modular");
    // The comparison is recomputed for the new current choice, and it stays on this screen.
    expect(s.screen).toBe("compare");
    // The list reordered under the focused id; focus moved to a real control.
    expect(focus(s)).toBe("alt.current");
    expect(s.alternatives.alternatives[0]).toMatchObject({
      id: "current",
      recommendation: { recipe: "web-modular" },
    });
  });
  it("shows the current choice as already selected and does not change anything", () => {
    const s = open(start({ profile: { app: "web" } }), "compare");
    expect(focus(s)).toBe("alt.current");
    const same = press(s, enter);
    expect(same.draft).toBe(s.draft);
    expect(same.notice).toMatch(/already your current choice/);
  });
  it("lists excluded choices with their reason but never lets focus or Enter select them", () => {
    const { policies } = {
      policies: [
        {
          schemaVersion: 1 as const,
          id: "only-vite",
          allowedAdapters: ["vite" as const],
        },
      ],
    };
    // A CLI's only default adapter is denied: the single choice is excluded with a reason.
    let s = open(start({ profile: { app: "cli" }, policies }), "compare");
    const excluded = controlsFor("compare", s).filter((c) => !c.enabled);
    expect(excluded.map((c) => c.id)).toEqual(["excluded.current"]);
    expect(s.alternatives.alternatives).toEqual([]);
    expect(detailLines(s).about.join(" ")).toMatch(
      /Excluded: Current recommendation: only-vite does not allow setup adapter builtin/,
    );
    expect(detailLines(s).about.join(" ")).toMatch(
      /Fix: Choose an adapter the policies allow/,
    );
    const before = s.draft;
    s = press(s, { downArrow: true }, { downArrow: true }, enter);
    expect(s.draft).toBe(before);
    expect(s.effects).toEqual([]);
    // Policy-excluded and unsupported choices cannot be forced via the action either.
    expect(
      run(s, { type: "focus-to", control: "excluded.current" }).notice,
    ).toMatch(/not available/);
  });
  it("invalidates a resolved review when a choice is made", () => {
    let s = open(start({ profile: { app: "web" } }), "compare");
    s = run(s, { type: "resolve-start" });
    const requestId = (s.operation as { requestId: number }).requestId;
    s = run(s, { type: "resolve-done", requestId, revision: 0, planId: "p" });
    expect(s.operation.kind).toBe("resolved-review");
    s = run(s, { type: "focus-to", control: "alt.architecture:modular" });
    s = press(s, enter);
    expect(s.operation.kind).toBe("idle");
    expect(
      run(s, { type: "execute-start" }).effects.filter(
        (e) => e.type === "execute",
      ),
    ).toEqual([]);
  });
  it("keeps a literal pack through a conflicting choice, explains it, and revalidates when the choice is reversed", () => {
    let s = open(
      start({
        profile: { app: "web" },
        pack: {
          schemaVersion: 1,
          recipe: "web-thin",
          files: [{ path: "NOTES.md", content: "x" }],
        },
      }),
      "compare",
    );
    s = run(s, { type: "focus-to", control: "alt.architecture:modular" });
    expect(detailLines(s).about.join(" ")).toMatch(
      /Conflicts with your loaded input: Template pack must match.*Still selectable; nothing is removed/,
    );
    s = press(s, enter);
    expect(s.draft.pack?.recipe).toBe("web-thin"); // not removed
    expect(s.preview).toMatchObject({
      status: "invalid",
      code: "PACK_RECIPE_MISMATCH",
    });
    expect(press(s, { input: "p" }).screen).toBe("compare"); // review is blocked while invalid
    // Choosing the original shape again revalidates.
    s = run(s, { type: "focus-to", control: "alt.architecture:thin" });
    s = press(s, enter);
    expect(s.preview.status).toBe("valid");
    expect(s.draft.pack?.recipe).toBe("web-thin");
  });
  it("lets a programming error in the comparison surface instead of dropping a choice", () => {
    expect(() =>
      createInitialState({
        draft: draftOf(),
        viewport: { columns: 100, rows: 40 },
        terminal: { color: true, screenReader: false },
        previewFor: defaultPreviewFor,
        alternativesFor: () => {
          throw new TypeError("bug in comparison");
        },
      }),
    ).toThrow(TypeError);
  });
});

describe("recipe screen", () => {
  const assessment = (
    over: Partial<EvidenceAssessment> = {},
  ): EvidenceAssessment => ({
    status: "none",
    label: "No promoted evidence recorded",
    reasons: ["none recorded"],
    stages: [],
    presentation: { status: "not-assessed", label: "Not assessed", detail: "" },
    ...over,
  });
  it("cycles recipes by registry id and describes the selected one from code capabilities", () => {
    let s = open(start({ profile: { app: "web" } }), "recipe");
    expect(focus(s)).toBe("recipe.select");
    expect(detailLines(s).about.join(" ")).toMatch(/web · thin architecture/);
    s = press(s, { rightArrow: true });
    expect(s.recipeId).toBe("web-modular");
    s = press(
      s,
      { rightArrow: true },
      { rightArrow: true },
      { rightArrow: true },
    );
    expect(s.recipeId).toBe("api-modular");
    expect(detailLines(s).about.join(" ")).toMatch(
      /Fit: not your current recipe/,
    );
    const mobile = press(
      open(start({ profile: { app: "mobile" } }), "recipe"),
      {},
    );
    expect(detailLines(mobile).about.join(" ")).toMatch(
      /Not verified here: browser \(unavailable\), native \(unavailable\)/,
    );
    expect(detailLines(s).about.join(" ")).toMatch(
      /Versions: Bundled catalog version pins|Versions: Not assessed/,
    );
  });
  it("reads evidence only on an explicit action, once, for the draft it was started against", () => {
    let s = open(start({ profile: { app: "cli" } }), "recipe");
    expect(s.effects).toEqual([]);
    expect(detailLines(s).about.join(" ")).toMatch(
      /not read\. Enter reads one local record/,
    );
    s = run(s, { type: "focus-to", control: "recipe.read" });
    s = press(s, enter);
    expect(s.effects).toHaveLength(1);
    const effect = s.effects[0]!;
    expect(effect).toMatchObject({ type: "read-evidence", draft: s.draft });
    expect(s.evidence).toMatchObject({ state: "reading", revision: 0 });
    expect(press(s, enter).effects).toHaveLength(1); // no second read while reading
    const requestId = (effect as { requestId: number }).requestId;
    // Foreign request ids are ignored; the matching one is applied once.
    expect(
      run(s, {
        type: "evidence-done",
        requestId: requestId + 5,
        assessment: assessment(),
      }).evidence.state,
    ).toBe("reading");
    const done = run(s, {
      type: "evidence-done",
      requestId,
      assessment: assessment(),
    });
    expect(done.evidence).toMatchObject({ state: "ready" });
    expect(detailLines(done).about.join(" ")).toMatch(
      /Execution evidence: No promoted evidence recorded none recorded/,
    );
    expect(
      run(done, {
        type: "evidence-done",
        requestId,
        assessment: assessment({ label: "later" }),
      }),
    ).toBe(done);
    // Any edit makes the read result stale; a late completion is dropped.
    const edited = run(
      s,
      { type: "navigate", screen: "shape" },
      { type: "focus-to", control: "quality" },
      { type: "adjust", direction: 1 },
    );
    expect(edited.evidence.state).toBe("idle");
    expect(
      run(edited, {
        type: "evidence-done",
        requestId,
        assessment: assessment(),
      }).evidence.state,
    ).toBe("idle");
    const failed = run(s, {
      type: "evidence-failed",
      requestId,
      message: "Cannot read cache.",
    });
    expect(failed.evidence).toEqual({
      state: "error",
      message: "Cannot read cache.",
    });
    expect(detailLines(failed).about.join(" ")).toMatch(
      /could not be read \(Cannot read cache\.\)/,
    );
  });
  it("presents applicable and non-applicable evidence differently and never badges the latter", () => {
    const base = open(start({ profile: { app: "cli" } }), "recipe");
    const reading = press(
      run(base, { type: "focus-to", control: "recipe.read" }),
      enter,
    );
    const requestId = (reading.effects[0] as { requestId: number }).requestId;
    const stages = [
      { stage: "source", status: "passed" as const, detail: "ok" },
      { stage: "browser", status: "unavailable" as const, detail: "x" },
    ];
    const wrong = run(reading, {
      type: "evidence-done",
      requestId,
      assessment: assessment({
        status: "not-applicable",
        label: "Promoted evidence does not apply to this project",
        reasons: [
          "Evidence is for recipe web-thin; this project is cli-typescript.",
        ],
        stages,
      }),
    });
    const text = detailLines(wrong).about.join(" ");
    expect(text).toMatch(/does not apply to this project/);
    expect(text).toMatch(/Evidence is for recipe web-thin/);
    expect(text).toMatch(/Stages \(for another scope, informational\)/);
    const right = run(reading, {
      type: "evidence-done",
      requestId,
      assessment: assessment({
        status: "applicable",
        label: "cli-typescript · tested 2026-10-05",
        reasons: [],
        stages,
      }),
    });
    expect(detailLines(right).about.join(" ")).toMatch(
      /Stages: source passed, browser unavailable/,
    );
    expect(detailLines(right).about.join(" ")).not.toMatch(/informational/);
  });
  it("refuses to read evidence for an invalid project", () => {
    // SSR on a CLI is invalid, but the Recipe screen stays reachable and editable.
    let s = open(
      start({
        profile: { app: "cli" },
        explicitRequirements: { rendering: "ssr" },
      }),
      "recipe",
    );
    expect(s.preview.status).toBe("invalid");
    s = run(s, { type: "focus-to", control: "recipe.read" });
    s = press(s, enter);
    expect(s.effects).toEqual([]);
    expect(s.evidence.state).toBe("idle");
    expect(s.notice).toMatch(
      /Fix the highlighted problem first; evidence needs a valid project/,
    );
  });
});
