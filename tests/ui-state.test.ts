import { describe, expect, it } from "vitest";
import { createEffectRunner } from "../src/ui/controller.js";
import { ensureVisible, selectLayout } from "../src/ui/layout.js";
import {
  controlsFor,
  createInitialState,
  createReducer,
  defaultPreviewFor,
  focusedControl,
  mapKey,
  type Action,
  type KeyInput,
  type UiState,
} from "../src/ui/state.js";
import { detectTerminal } from "../src/ui/terminal.js";
import { draftOf, teamPolicy } from "./application-fixture.js";

const reduce = createReducer({ previewFor: defaultPreviewFor });
const start = (
  over: {
    columns?: number;
    rows?: number;
    available?: UiState["available"];
    sources?: Parameters<typeof draftOf>[0];
  } = {},
): UiState =>
  createInitialState({
    draft: draftOf(over.sources),
    viewport: { columns: over.columns ?? 100, rows: over.rows ?? 40 },
    terminal: { color: true, screenReader: false },
    previewFor: defaultPreviewFor,
    ...(over.available ? { available: over.available } : {}),
  });
const run = (state: UiState, ...actions: Action[]): UiState =>
  actions.reduce(reduce, state);
const press = (
  state: UiState,
  ...keys: (Partial<KeyInput> & { input?: string })[]
): UiState =>
  keys.reduce(
    (s, k) => reduce(s, { type: "key", key: { input: "", ...k } }),
    state,
  );
const focus = (s: UiState) => focusedControl(s)?.id;
const down = { downArrow: true };
const tab = { tab: true };

describe("control identity and focus", () => {
  it("cycles enabled controls by stable id in both directions", () => {
    let s = start();
    expect(focus(s)).toBe("app");
    s = press(s, tab, tab, tab, tab, tab, tab, tab, tab);
    expect(focus(s)).toBe("review");
    s = press(s, tab);
    expect(focus(s)).toBe("name"); // wraps
    s = press(s, { tab: true, shift: true });
    expect(focus(s)).toBe("review");
    expect(controlsFor("shape", s).map((c) => c.id)).toEqual([
      "name",
      "app",
      "dataGB",
      "users",
      "lifetimeMonths",
      "quality",
      "teamSize",
      "architecture",
      "cloud",
      "review",
    ]);
  });
  it("arrows adjust only the focused control and Home/End reach exact limits", () => {
    let s = press(start(), down); // app -> dataGB
    expect(focus(s)).toBe("dataGB");
    const before = s.draft.profile;
    s = press(s, { home: true });
    expect(s.draft.profile.dataGB).toBe(0);
    expect(s.draft.profile.users).toBe(before.users);
    s = press(s, { end: true });
    expect(s.draft.profile.dataGB).toBe(1_000_000);
    expect(s.draft.inputRevision).toBe(2);
    // At a limit another step changes nothing and bumps no revision.
    expect(press(s, { rightArrow: true }).draft.inputRevision).toBe(2);
    const quality = press(s, down, down, down);
    expect(focus(quality)).toBe("quality");
    expect(press(quality, { leftArrow: true }).draft.profile.quality).toBe(
      quality.draft.profile.quality - 5,
    );
  });
  it("Enter moves forward on a value control and activates only the focused action", () => {
    let s = press(start(), { return: true });
    expect(focus(s)).toBe("dataGB");
    s = run(s, { type: "focus-to", control: "review" });
    s = press(s, { return: true });
    expect(s.screen).toBe("review");
    expect(s.effects).toEqual([]);
    expect(focus(s)).toBe("create");
    s = press(s, { return: true });
    expect(s.effects).toEqual([
      { id: 1, type: "finish", outcome: { kind: "submit", draft: s.draft } },
    ]);
    // A repeated Enter cannot produce a second effect once an outcome exists.
    expect(press(s, { return: true }).effects).toHaveLength(1);
  });
});

describe("text editing", () => {
  const atName = (s = start()) => run(s, { type: "focus-to", control: "name" });
  it("keeps q, p and brackets printable and accepts a pasted string whole", () => {
    let s = atName();
    s = press(
      s,
      { input: "q" },
      { input: "p" },
      { input: "[" },
      { input: "]" },
      { input: "b" },
    );
    expect(s.editor?.buffer).toBe("my-appqp[]b");
    expect(s.effects).toEqual([]);
    expect(s.screen).toBe("shape");
    s = press(s, { ctrl: true, input: "u" }, { input: "quickstart" });
    expect(s.editor?.buffer).toBe("quickstart");
    expect(s.editor?.error).toBeUndefined();
  });
  it("shows an error for an invalid buffer, retains it on Enter and never commits it", () => {
    let s = atName();
    s = press(s, { input: "X" }); // uppercase: invalid
    expect(s.editor?.buffer).toBe("my-appX");
    expect(s.editor?.error).toMatch(/lowercase/);
    const before = s.draft;
    s = press(s, { return: true });
    expect(s.editor?.buffer).toBe("my-appX");
    expect(s.editor?.error).toBeDefined();
    expect(s.draft).toBe(before);
    // Navigation also refuses to leave an invalid editor.
    expect(focus(press(s, tab))).toBe("name");
    expect(focus(press(s, down))).toBe("name");
    // Fixing the buffer allows the commit and focus moves on.
    s = press(s, { backspace: true });
    expect(s.editor?.error).toBeUndefined();
    s = press(s, { input: "-2" }, { return: true });
    expect(s.draft.profile.name).toBe("my-app-2");
    expect(s.editor).toBeUndefined();
    expect(focus(s)).toBe("app");
  });
  it("restores the last committed value on Escape and does not leave the screen", () => {
    let s = atName();
    s = press(s, { ctrl: true, input: "u" }, { input: "scratch" });
    s = press(s, { escape: true });
    expect(s.editor).toBeUndefined();
    expect(s.draft.profile.name).toBe("my-app");
    expect(s.draft.inputRevision).toBe(0);
    expect(s.effects).toEqual([]);
    // Escape with nothing to close and nowhere to go back finishes with cancel.
    expect(press(s, { escape: true }).effects[0]).toMatchObject({
      type: "finish",
      outcome: { kind: "cancel" },
    });
  });
  it("rejects reserved and over-long names, bounds the buffer and strips control characters", () => {
    let s = press(atName(), { ctrl: true, input: "u" }, { input: "con" });
    expect(s.editor?.error).toBeDefined();
    s = press(s, { ctrl: true, input: "u" }, { input: "a".repeat(65) });
    expect(s.editor?.error).toBeDefined();
    s = press(
      s,
      { ctrl: true, input: "u" },
      { input: "ok\u001b[31m\u0000name" },
    );
    expect(s.editor?.buffer).toBe("ok[31mname");
    s = press(s, { ctrl: true, input: "u" }, { input: "x".repeat(500) });
    expect(s.editor!.buffer.length).toBe(128);
  });
  it("commits a valid buffer as a new revision when focus leaves", () => {
    let s = press(atName(), { ctrl: true, input: "u" }, { input: "shop" }, tab);
    expect(s.draft.profile.name).toBe("shop");
    expect(s.draft.inputRevision).toBe(1);
    expect(s.editor).toBeUndefined();
    // Committing an unchanged buffer is not an edit.
    s = press(
      run(s, { type: "focus-to", control: "name" }),
      { input: "z" },
      { backspace: true },
      tab,
    );
    expect(s.draft.inputRevision).toBe(1);
  });
});

describe("navigation, back and viewport", () => {
  it("restores focus and scroll after Back and keeps edits across screens", () => {
    let s = start({ rows: 24, columns: 60 });
    s = run(s, { type: "focus-to", control: "cloud" });
    const scroll = s.scroll.shape;
    expect(scroll).toBeGreaterThan(0);
    s = press(s, { input: "p" });
    expect(s.screen).toBe("review");
    expect(s.history).toEqual(["shape"]);
    s = press(s, { escape: true });
    expect(s.screen).toBe("shape");
    expect(focus(s)).toBe("cloud");
    expect(s.scroll.shape).toBe(scroll);
    // b is Back only on the review screen.
    s = press(press(s, { input: "p" }), { input: "b" });
    expect(s.screen).toBe("shape");
  });
  it("resizing keeps the draft and focus and brings the focused control back into view", () => {
    let s = start({ columns: 100, rows: 40 });
    s = run(s, { type: "focus-to", control: "cloud" });
    const draft = s.draft;
    for (const [columns, rows] of [
      [60, 24],
      [80, 24],
      [60, 40],
      [120, 18],
      [100, 30],
    ] as const) {
      s = run(s, { type: "resize", viewport: { columns, rows } });
      expect(s.draft).toBe(draft);
      expect(focus(s)).toBe("cloud");
      const layout = selectLayout({ columns, rows });
      const ids = controlsFor("shape", s).map((c) => c.id);
      const start = s.scroll.shape ?? 0;
      const index = ids.indexOf("cloud");
      expect(index).toBeGreaterThanOrEqual(start);
      expect(index).toBeLessThan(
        start + Math.max(layout.controlRows, ids.length),
      );
    }
  });
  it("rejects navigation to screens that are not available and cycles those that are", () => {
    let s = run(start(), { type: "navigate", screen: "compare" });
    expect(s.screen).toBe("shape");
    expect(s.notice).toMatch(/not available/);
    s = start({ available: ["shape", "advanced", "setup"] });
    // Bracket keys cycle only when another screen exists; focus stays per screen.
    s = press(s, { input: "]" });
    expect(s.screen).toBe("advanced");
    expect(press(start(), { input: "]" }).screen).toBe("shape");
    expect(press(s, { input: "[" }).screen).toBe("shape");
  });
  it("blocks review while the preview is invalid and says why", () => {
    let s = start({
      sources: { profile: { app: "mobile" }, features: ["backend", "auth"] },
    });
    expect(s.preview.status).toBe("invalid");
    s = press(s, { input: "p" });
    expect(s.screen).toBe("shape");
    expect(s.notice).toMatch(/highlighted problem/);
    expect(s.effects).toEqual([]);
    // An invalid screen cannot reach Create even by direct action.
    expect(run(s, { type: "navigate", screen: "review" }).screen).toBe("shape");
  });
  it("only allows leaving while the terminal is below the minimum size", () => {
    let s = start({ columns: 59, rows: 30 });
    const before = s;
    s = press(s, down, { rightArrow: true }, { input: "p" }, { input: "x" });
    expect(s.draft).toBe(before.draft);
    expect(s.screen).toBe("shape");
    expect(press(s, { escape: true }).effects[0]).toMatchObject({
      outcome: { kind: "cancel" },
    });
    expect(press(s, { ctrl: true, input: "c" }).effects[0]).toMatchObject({
      outcome: { kind: "cancel" },
    });
    // Growing the terminal restores normal behavior without changing intent.
    s = run(s, { type: "resize", viewport: { columns: 100, rows: 30 } });
    expect(s.draft).toBe(before.draft);
    expect(press(s, { rightArrow: true }).draft.profile.app).not.toBe(
      before.draft.profile.app,
    );
  });
  it("shows the effective quality floor without changing the requested value", () => {
    const s = start({
      sources: {
        profile: { quality: 20 },
        policies: [teamPolicy({ minimumQuality: 90 })],
      },
    });
    expect(s.preview.status === "valid" && s.preview.qualityFloor).toEqual({
      requested: 20,
      effective: 90,
      reasons: ["team requires quality 90 or higher."],
    });
    expect(s.draft.profile.quality).toBe(20);
  });
  it("keeps the last valid recommendation, labeled stale, while an edit is invalid", () => {
    // SSR is valid on web; moving the application control to mobile conflicts.
    let s = start({
      sources: {
        profile: { app: "web" },
        explicitRequirements: { rendering: "ssr" },
      },
    });
    expect(s.preview.status).toBe("valid");
    const valid =
      s.preview.status === "valid" ? s.preview.recommendation : undefined;
    s = press(s, { rightArrow: true });
    expect(s.draft.profile.app).toBe("mobile");
    expect(s.preview).toMatchObject({
      status: "invalid",
      code: "SSR_APP_CONFLICT",
      fields: ["requirements.rendering", "profile.app"],
      stale: valid,
    });
    // Going back restores a fresh valid preview with no stale marker.
    s = press(s, { leftArrow: true });
    expect(s.preview.status).toBe("valid");
    expect("stale" in s.preview).toBe(false);
  });
});

describe("asynchronous operation state", () => {
  const ready = () => start();
  it("starts resolution once per request, binds it to the draft revision and ignores late or foreign results", () => {
    let s = run(ready(), { type: "resolve-start" });
    expect(s.operation).toMatchObject({ kind: "resolving", revision: 0 });
    const requestId = (s.operation as { requestId: number }).requestId;
    expect(s.effects).toEqual([
      {
        id: requestId,
        type: "resolve",
        requestId,
        revision: 0,
        draft: s.draft,
        refresh: false,
      },
    ]);
    // A second start while resolving is rejected and produces no effect.
    const again = run(s, { type: "resolve-start" });
    expect(again.effects).toHaveLength(1);
    expect(again.notice).toBeDefined();
    // A result for another request, or another revision, cannot attach.
    expect(
      run(s, {
        type: "resolve-done",
        requestId: requestId + 7,
        revision: 0,
        planId: "x",
      }).operation.kind,
    ).toBe("resolving");
    expect(
      run(s, { type: "resolve-done", requestId, revision: 3, planId: "x" })
        .operation.kind,
    ).toBe("resolving");
    s = run(s, {
      type: "resolve-done",
      requestId,
      revision: 0,
      planId: "plan-1",
    });
    expect(s.operation).toEqual({
      kind: "resolved-review",
      requestId,
      revision: 0,
      planId: "plan-1",
    });
  });
  it("invalidates resolution and review when the draft is edited, and drops a late result", () => {
    let s = run(ready(), { type: "resolve-start" });
    const requestId = (s.operation as { requestId: number }).requestId;
    s = press(s, down, { rightArrow: true }); // edit while resolving
    expect(s.operation.kind).toBe("idle");
    expect(s.effects.map((e) => e.type)).toEqual(["resolve", "cancel-resolve"]);
    // The old request now completes: it is not attached.
    expect(
      run(s, { type: "resolve-done", requestId, revision: 0, planId: "late" })
        .operation.kind,
    ).toBe("idle");
    // A resolved review is invalidated by any later edit.
    s = run(start(), { type: "resolve-start" });
    const id2 = (s.operation as { requestId: number }).requestId;
    s = run(s, {
      type: "resolve-done",
      requestId: id2,
      revision: 0,
      planId: "p",
    });
    s = press(s, down, { rightArrow: true });
    expect(s.operation.kind).toBe("idle");
    expect(
      run(s, { type: "execute-start" }).effects.filter(
        (e) => e.type === "execute",
      ),
    ).toEqual([]);
  });
  it("refuses to resolve an invalid draft or while an editor is open", () => {
    const invalid = start({
      sources: { profile: { app: "web" }, features: ["backend"] },
    });
    expect(run(invalid, { type: "resolve-start" })).toMatchObject({
      operation: { kind: "idle" },
      effects: [],
    });
    const editing = press(run(start(), { type: "focus-to", control: "name" }), {
      input: "x",
    });
    expect(run(editing, { type: "resolve-start" }).operation.kind).toBe("idle");
  });
  it("records resolve failure only for the active request and allows retry or dismissal", () => {
    let s = run(ready(), { type: "resolve-start" });
    const requestId = (s.operation as { requestId: number }).requestId;
    expect(
      run(s, { type: "resolve-failed", requestId: 99, code: "X", message: "m" })
        .operation.kind,
    ).toBe("resolving");
    s = run(s, {
      type: "resolve-failed",
      requestId,
      code: "REGISTRY_FAILED",
      message: "offline",
    });
    expect(s.operation).toMatchObject({
      kind: "resolve-failed",
      code: "REGISTRY_FAILED",
    });
    expect(run(s, { type: "resolve-start" }).operation.kind).toBe("resolving");
    expect(run(s, { type: "resolve-dismiss" }).operation.kind).toBe("idle");
    const resolving = run(ready(), { type: "resolve-start" });
    expect(
      run(resolving, { type: "resolve-dismiss" }).effects.at(-1),
    ).toMatchObject({ type: "cancel-resolve" });
  });
  it("executes only a resolved review of the current revision, blocks edits while running and routes Ctrl+C through cancellation", () => {
    let s = run(ready(), { type: "execute-start" });
    expect(s.operation.kind).toBe("idle");
    expect(s.notice).toBeDefined();
    s = run(ready(), { type: "resolve-start" });
    const requestId = (s.operation as { requestId: number }).requestId;
    // The reviewed plan travels with the review; execution forecasts phases from it.
    const review = {
      plan: { adapter: "builtin", profile: s.draft.profile, features: [] },
      review: { install: false, verify: false },
    } as never;
    s = run(
      s,
      { type: "resolve-done", requestId, revision: 0, planId: "p", review },
      { type: "execute-start" },
    );
    const operationId = (s.operation as { operationId: number }).operationId;
    expect(s.effects.at(-1)).toMatchObject({
      id: operationId,
      type: "execute",
      operationId,
    });
    expect(s.execution).toMatchObject({ operationId });
    const draft = s.draft;
    s = press(s, down, { rightArrow: true });
    expect(s.draft).toBe(draft);
    expect(s.notice).toMatch(/blocks edits/);
    // q does not quit a running operation; Ctrl+C requests cancellation once, then forces.
    expect(press(s, { input: "q" }).effects.at(-1)).toMatchObject({
      type: "execute",
    });
    expect(press(s, { input: "q" }).notice).toMatch(/Ctrl\+C/);
    s = press(s, { ctrl: true, input: "c" });
    expect(s.operation).toEqual({ kind: "cancelling", operationId });
    expect(s.effects.at(-1)).toMatchObject({
      type: "cancel-execute",
      operationId,
    });
    s = press(s, { ctrl: true, input: "c" });
    expect(s.effects.filter((e) => e.type === "cancel-execute")).toHaveLength(
      2,
    );
    expect(
      run(s, {
        type: "execute-finished",
        operationId: operationId + 5,
        outcome: "success",
      }).operation.kind,
    ).toBe("cancelling");
    s = run(s, { type: "execute-finished", operationId, outcome: "cancelled" });
    expect(s.operation).toEqual({
      kind: "terminal-result",
      operationId,
      outcome: "cancelled",
    });
    expect(press(s, down, { rightArrow: true }).operation.kind).toBe("idle");
  });
  it("cancels a resolving request with Ctrl+C instead of exiting, and exits when idle", () => {
    const s = press(run(ready(), { type: "resolve-start" }), {
      ctrl: true,
      input: "c",
    });
    expect(s.operation.kind).toBe("idle");
    expect(s.effects.at(-1)).toMatchObject({ type: "cancel-resolve" });
    expect(s.outcome).toBeUndefined();
    expect(press(ready(), { ctrl: true, input: "c" }).effects[0]).toMatchObject(
      { outcome: { kind: "cancel" } },
    );
  });
});

describe("effects and totality", () => {
  it("runs each effect id once, however often the pass repeats", () => {
    const seen: number[] = [];
    const runner = createEffectRunner(() => ({
      finish: (e) => void seen.push(e.id),
    }));
    const effects = [
      { id: 4, type: "finish", outcome: { kind: "cancel" } },
      { id: 5, type: "finish", outcome: { kind: "cancel" } },
    ] as const;
    expect(runner.run(effects)).toEqual([4, 5]);
    expect(runner.run(effects)).toEqual([]);
    expect(
      runner.run([
        ...effects,
        { id: 6, type: "finish", outcome: { kind: "cancel" } },
      ]),
    ).toEqual([6]);
    expect(seen).toEqual([4, 5, 6]);
  });
  it("acknowledges effects by id and gives every effect a unique id", () => {
    let s = run(start(), { type: "resolve-start" });
    s = run(s, { type: "resolve-dismiss" });
    const ids = s.effects.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(
      run(s, { type: "ack", ids: [ids[0]!] }).effects.map((e) => e.id),
    ).toEqual(ids.slice(1));
  });
  it("handles every action type without throwing, including from awkward states", () => {
    const actions: Action[] = [
      { type: "key", key: { input: "x" } },
      { type: "focus", direction: 1 },
      { type: "focus-to", control: "missing" },
      { type: "adjust", direction: 1 },
      { type: "type", text: "a" },
      { type: "erase" },
      { type: "clear-editor" },
      { type: "enter" },
      { type: "escape" },
      { type: "preview" },
      { type: "navigate", screen: "inspect" },
      { type: "cycle-screen", direction: -1 },
      { type: "cancel", source: "q" },
      { type: "resize", viewport: { columns: 10, rows: 5 } },
      { type: "terminal", mode: { color: false, screenReader: true } },
      { type: "ack", ids: [] },
      { type: "resolve-start" },
      { type: "resolve-done", requestId: 1, revision: 0, planId: "p" },
      { type: "resolve-failed", requestId: 1, code: "C", message: "m" },
      { type: "resolve-dismiss" },
      { type: "execute-start" },
      { type: "execute-finished", operationId: 1, outcome: "failed" },
    ];
    for (const initial of [
      start(),
      start({ columns: 20, rows: 5 }),
      start({ sources: { profile: { app: "web" }, features: ["backend"] } }),
    ])
      for (const action of actions)
        expect(() => reduce(initial, action)).not.toThrow();
    // Anything after an outcome is inert.
    const finished = press(start(), { escape: true });
    for (const action of actions.filter((a) => a.type !== "ack"))
      expect(reduce(finished, action)).toBe(finished);
    expect(() => reduce(start(), { type: "bogus" } as never)).toThrow(
      /Unhandled UI action/,
    );
  });
  it("maps keys against current state only", () => {
    const s = start();
    expect(mapKey(s, { input: "q" })).toEqual({ type: "cancel", source: "q" });
    expect(mapKey(s, { input: "c", ctrl: true })).toEqual({
      type: "cancel",
      source: "ctrl-c",
    });
    expect(mapKey(s, { input: "z" })).toBeUndefined();
    expect(mapKey(s, { input: "x", meta: true })).toBeUndefined();
    const name = run(s, { type: "focus-to", control: "name" });
    expect(mapKey(name, { input: "q" })).toEqual({ type: "type", text: "q" });
    expect(mapKey(name, { input: "", leftArrow: true })).toBeUndefined();
  });
});

describe("layout and terminal modes", () => {
  it("selects the documented layouts and falls back to guidance below the minimum", () => {
    expect(selectLayout({ columns: 120, rows: 40 })).toMatchObject({
      mode: "wide",
      sideBySide: true,
      compact: false,
    });
    expect(selectLayout({ columns: 80, rows: 24 })).toMatchObject({
      mode: "standard",
      sideBySide: true,
      compact: true,
    });
    expect(selectLayout({ columns: 60, rows: 24 })).toMatchObject({
      mode: "narrow",
      sideBySide: false,
      compact: true,
    });
    for (const [columns, rows] of [
      [59, 40],
      [120, 17],
      [0, 0],
      [40, 10],
    ] as const)
      expect(selectLayout({ columns, rows }).mode).toBe("size-help");
    // Width never exceeds the real terminal.
    expect(selectLayout({ columns: 200, rows: 50 }).width).toBe(126);
    expect(selectLayout({ columns: 63, rows: 24 }).width).toBe(63);
  });
  it("keeps the focused index inside the scroll window for any viewport", () => {
    for (let count = 1; count <= 12; count++)
      for (let capacity = 1; capacity <= 12; capacity++)
        for (let index = 0; index < count; index++)
          for (const scroll of [0, 3, 99, -4]) {
            const next = ensureVisible(scroll, index, capacity, count);
            expect(next).toBeGreaterThanOrEqual(0);
            if (count > capacity) {
              expect(index).toBeGreaterThanOrEqual(next);
              expect(index).toBeLessThan(next + capacity);
              expect(next).toBeLessThanOrEqual(count - capacity);
            } else expect(next).toBe(0);
          }
  });
  it("disables color for NO_COLOR, TERM=dumb or a stream without color, and enables screen-reader on request", () => {
    expect(detectTerminal({ env: {} })).toEqual({
      color: true,
      screenReader: false,
    });
    expect(detectTerminal({ env: { NO_COLOR: "1" } }).color).toBe(false);
    expect(detectTerminal({ env: { NO_COLOR: "" } }).color).toBe(true);
    expect(detectTerminal({ env: { TERM: "dumb" } }).color).toBe(false);
    expect(detectTerminal({ env: {}, hasColors: false }).color).toBe(false);
    expect(detectTerminal({ env: {}, screenReader: true }).screenReader).toBe(
      true,
    );
    expect(
      detectTerminal({ env: { INK_SCREEN_READER: "true" } }).screenReader,
    ).toBe(true);
  });
});
