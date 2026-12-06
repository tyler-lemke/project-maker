import { describe, expect, it } from "vitest";
import {
  loadInput as realLoad,
  type LoadResult,
} from "../src/application/inputs.js";
import {
  createReducer,
  createInitialState,
  defaultPreviewFor,
  focusedControl,
  type Action,
  type KeyInput,
  type UiState,
} from "../src/ui/state.js";
import { detailLines } from "../src/ui/detail.js";
import { controlsFor } from "../src/ui/controls.js";
import { draftOf, scratch, teamPolicy } from "./application-fixture.js";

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
    available: ["shape", "advanced", "setup"],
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
const type = (s: UiState, text: string) => press(s, { input: text });
const to = (s: UiState, control: string) =>
  run(s, { type: "focus-to", control });
const screen = (s: UiState, id: "advanced" | "setup") =>
  press(s, { input: "]" }).screen === id
    ? press(s, { input: "]" })
    : press(press(s, { input: "]" }), { input: "]" });
const focus = (s: UiState) => focusedControl(s)?.id;
const enter = { return: true };

describe("advanced requirements through the keyboard", () => {
  it("selects SSR, switches the adapter through the shared preview and returns to spa", () => {
    let s = screen(start({ profile: { app: "web" } }), "advanced");
    expect(s.screen).toBe("advanced");
    s = to(s, "req.rendering");
    s = press(s, { rightArrow: true });
    expect(s.draft.requirements.rendering).toBe("ssr");
    expect(s.preview).toMatchObject({ status: "valid" });
    expect(
      s.preview.status === "valid" && s.preview.detail?.setup.adapter,
    ).toMatchObject({ adapter: "next", basis: "requirement" });
    s = press(s, { leftArrow: true });
    expect(s.draft.requirements.rendering).toBe("spa");
    // SSR on a non-web app is blocked, retained and explained.
    const cli = to(
      screen(start({ profile: { app: "cli" } }), "advanced"),
      "req.rendering",
    );
    const blocked = press(cli, { rightArrow: true });
    expect(blocked.draft.requirements.rendering).toBe("ssr");
    expect(blocked.preview).toMatchObject({
      status: "invalid",
      code: "SSR_APP_CONFLICT",
    });
    expect(detailLines(blocked).status.join(" ")).toMatch(
      /SSR_APP_CONFLICT[\s\S]*requirements\.rendering[\s\S]*Fix: Set Application/,
    );
  });
  it("edits concurrency numerically with a retained error, Escape restoring and no drift", () => {
    let s = to(screen(start(), "advanced"), "req.concurrency");
    expect(s.draft.requirements.concurrency).toBe(10);
    s = type(s, "x"); // not a digit: ignored, no editor opens
    expect(s.editor).toBeUndefined();
    s = press(s, { ctrl: true, input: "u" });
    expect(s.editor?.buffer).toBe("");
    expect(s.editor?.error).toMatch(/1 to 1,000,000/);
    s = type(s, "0");
    expect(press(s, enter).editor?.buffer).toBe("0");
    expect(press(s, enter).draft.requirements.concurrency).toBe(10);
    s = press(s, { escape: true });
    expect(s.editor).toBeUndefined();
    expect(s.draft.requirements.concurrency).toBe(10);
    s = press(s, { input: "2" }, { input: "50" }, enter);
    expect(s.draft.requirements.concurrency).toBe(250);
    expect(
      press(
        to(s, "req.concurrency"),
        { ctrl: true, input: "u" },
        { input: "1000001" },
        enter,
      ).editor?.error,
    ).toBeDefined();
    // r is printable inside an editor, and resets the field outside one.
    expect(focus(s)).toBe("req.budget");
    s = to(s, "req.concurrency");
    s = press(s, { input: "r" }); // a number control: r is not typed and not a shortcut
    expect(s.draft.requirements.concurrency).toBe(250);
    s = press(s, { ctrl: true, input: "r" });
    expect(s.draft.requirements.concurrency).toBe(10);
    expect(press(s, { ctrl: true, input: "r" }).notice).toMatch(/default/);
    // On a choice control plain r resets, keeping every other requirement.
    const choice = press(
      to(
        screen(
          start({
            explicitRequirements: { budget: "flexible", workload: "batch" },
          }),
          "advanced",
        ),
        "req.budget",
      ),
      { input: "r" },
    );
    expect(choice.draft.requirements).toMatchObject({
      budget: "minimal",
      workload: "batch",
    });
  });
  it("resets only the requirements, leaving the profile and features alone", () => {
    let s = screen(
      start({
        profile: { app: "web", quality: 45 },
        explicitRequirements: { workload: "batch", budget: "flexible" },
        features: ["jobs"],
      }),
      "advanced",
    );
    s = to(s, "req.reset");
    s = press(s, enter);
    expect(s.draft.requirements).toMatchObject({
      workload: "interactive",
      budget: "minimal",
      concurrency: 10,
    });
    expect(s.draft.features).toEqual(["jobs"]);
    expect(s.draft.profile.quality).toBe(45);
  });
  it("toggles features with reasons: pin, locked removal, preserved explicit, blocked add", () => {
    let s = to(
      screen(start({ profile: { app: "web" } }), "advanced"),
      "feature.uploads",
    );
    s = press(s, enter);
    expect(s.draft.features).toEqual(["uploads"]);
    s = to(s, "feature.auth");
    expect(detailLines(s).about.join(" ")).toMatch(
      /Included, not selected: Uploads are owner-only/,
    );
    s = press(s, { input: " " });
    expect(s.draft.features.slice().sort()).toEqual(["auth", "uploads"]);
    // Locked while uploads needs it: the rejection is visible and nothing changes.
    const before = s.draft;
    s = press(s, { input: " " });
    expect(s.draft).toBe(before);
    expect(s.notice).toMatch(/uploads require.*auth/i);
    s = to(s, "feature.uploads");
    s = press(s, enter);
    expect(s.draft.features).toEqual(["auth"]);
    // An unsupported addition explains itself and does not change the draft.
    s = to(s, "feature.backend");
    const unchanged = s.draft;
    s = press(s, enter);
    expect(s.draft).toBe(unchanged);
    expect(s.notice).toMatch(/already include a backend.*Mobile or Static/);
    // The preview's feature status stays visible on the screen.
    expect(detailLines(s).about.join(" ")).toMatch(/Unsupported here/);
    // Preview feature status is always kept, whichever control is focused.
    for (const control of ["req.rendering", "feature.auth", "feature.backend"])
      expect(detailLines(to(s, control)).status.join(" ")).toMatch(
        /Preview features: auth \(explicit\)/,
      );
  });
  it("keeps explicit backend when shared data goes back to device, in both directions", () => {
    let s = screen(start({ profile: { app: "mobile" } }), "advanced");
    s = to(s, "req.sharing");
    s = press(s, { rightArrow: true }); // device -> shared
    expect(s.draft.requirements.sharing).toBe("shared");
    s = to(s, "feature.backend");
    expect(detailLines(s).about.join(" ")).toMatch(/Included, not selected/);
    s = press(s, enter); // pin it
    expect(s.draft.features).toEqual(["backend"]);
    expect(press(s, enter).notice).toMatch(/shared|server/i); // locked while shared
    s = to(s, "req.sharing");
    s = press(s, { leftArrow: true });
    expect(s.draft.features).toEqual(["backend"]);
    expect(s.preview.status).toBe("valid");
  });
});

describe("exact slider values", () => {
  it("accepts typed digits as an exact editor and never drifts after commit", () => {
    let s = to(start(), "dataGB");
    s = press(s, { input: "7" });
    expect(s.editor).toMatchObject({
      control: "dataGB",
      buffer: "7",
      original: "10",
    });
    // Wait: typing appended to the committed text; clear first for a clean entry.
    s = press(s, { ctrl: true, input: "u" }, { input: "12.5" }, enter);
    expect(s.draft.profile.dataGB).toBe(12.5);
    expect(focus(s)).toBe("users");
    // Zero and the endpoints are exact.
    s = to(s, "dataGB");
    s = press(s, { input: "0" }); // starts as "100"? start from committed 12.5 -> 12.50
    s = press(s, { ctrl: true, input: "u" }, { input: "0" }, enter);
    expect(s.draft.profile.dataGB).toBe(0);
    s = to(s, "dataGB");
    s = press(s, { ctrl: true, input: "u" }, { input: "1000000" }, enter);
    expect(s.draft.profile.dataGB).toBe(1_000_000);
    // Re-focusing and leaving without edits changes nothing.
    const revision = s.draft.inputRevision;
    s = press(to(s, "dataGB"), { tab: true });
    expect(s.draft.inputRevision).toBe(revision);
  });
  it("rejects values outside the existing physical bounds with a message, keeping the buffer", () => {
    const cases: [string, string, string][] = [
      ["dataGB", "1000001", "0 to 1,000,000 GB"],
      ["dataGB", "-5", ""],
      ["users", "0", "whole number from 1"],
      ["users", "12.5", "whole number"],
      ["lifetimeMonths", "0.1", "0.25 to 120"],
      ["lifetimeMonths", "121", "0.25 to 120"],
      ["quality", "100.5", "whole number from 0 to 100"],
      ["quality", "101", "whole number from 0 to 100"],
    ];
    for (const [control, value, message] of cases) {
      // The first typed digit starts an exact value; a sign cannot start one.
      const s = type(to(start(), control), value);
      if (value === "-5") {
        expect(s.editor).toBeUndefined();
        expect(s.draft.profile).toEqual(start().draft.profile);
        continue;
      }
      expect(s.editor?.error, `${control} ${value}`).toContain(message);
      const settled = press(s, enter);
      expect(settled.editor?.buffer).toBe(value);
      expect(settled.draft.profile).toEqual(s.draft.profile);
    }
    // Valid boundary values commit exactly.
    const q = press(
      to(start(), "quality"),
      { ctrl: true, input: "u" },
      { input: "100" },
      enter,
    );
    expect(q.draft.profile.quality).toBe(100);
    const life = press(
      to(start(), "lifetimeMonths"),
      { ctrl: true, input: "u" },
      { input: "0.25" },
      enter,
    );
    expect(life.draft.profile.lifetimeMonths).toBe(0.25);
    const users = press(
      to(start(), "users"),
      { ctrl: true, input: "u" },
      { input: "1e3" },
      enter,
    );
    expect(users.draft.profile.users).toBe(1000);
  });
  it("shows a policy floor beside an unchanged requested slider value", () => {
    let s = start({
      profile: { quality: 20 },
      policies: [teamPolicy({ minimumQuality: 90 })],
    });
    expect(
      s.preview.status === "valid" && s.preview.qualityFloor,
    ).toMatchObject({ requested: 20, effective: 90 });
    s = to(s, "quality");
    s = press(s, { rightArrow: true });
    expect(s.draft.profile.quality).toBe(25);
    expect(
      s.preview.status === "valid" && s.preview.qualityFloor,
    ).toMatchObject({ requested: 25, effective: 90 });
    expect(detailLines(screen(s, "setup")).status.join(" ")).toMatch(
      /Quality 25 → 90 by policy/,
    );
  });
});

describe("setup settings", () => {
  it("toggles install, verify and offline; verify implies install without clearing an explicit one", () => {
    let s = to(screen(start(), "setup"), "verify");
    s = press(s, enter);
    expect(s.draft.execution).toMatchObject({ verify: true, install: false });
    s = to(s, "install");
    expect(detailLines(s).about.join(" ")).toMatch(
      /Installs application dependencies with npm \(implied by verify\)/,
    );
    s = press(s, enter);
    expect(s.draft.execution).toMatchObject({ install: true, verify: true });
    s = to(s, "verify");
    s = press(s, { input: " " });
    expect(s.draft.execution).toMatchObject({ verify: false, install: true });
    s = to(s, "offline");
    s = press(s, { rightArrow: true });
    expect(s.draft.offline).toBe(true);
  });
  it("cycles adapters and channels, skipping options the policies forbid", () => {
    let s = to(screen(start({ profile: { app: "web" } }), "setup"), "adapter");
    const seen: string[] = [];
    for (let i = 0; i < 4; i++) {
      s = press(s, { rightArrow: true });
      seen.push(s.draft.adapter);
    }
    expect(seen).toEqual(["builtin", "vite", "auto", "builtin"]);
    // A policy that only allows builtin and the verified channel leaves nothing to cycle to.
    const locked = to(
      screen(
        start({
          profile: { app: "web" },
          policies: [
            teamPolicy({
              allowedAdapters: ["builtin"],
              allowedChannels: ["verified"],
            }),
          ],
        }),
        "setup",
      ),
      "channel",
    );
    expect(press(locked, { rightArrow: true }).draft.channel).toBe("verified");
    expect(press(locked, { rightArrow: true }).notice).toMatch(
      /No other option/,
    );
    const adapter = to(locked, "adapter");
    expect(press(adapter, { rightArrow: true }).draft.adapter).toBe("builtin");
    expect(
      press(press(adapter, { rightArrow: true }), { rightArrow: true }).draft
        .adapter,
    ).toBe("auto");
  });
  it("types paths without any effect and loads only on an explicit Load action", () => {
    let s = to(screen(start(), "setup"), "policy.path");
    const revision = s.draft.inputRevision;
    s = press(s, { input: "/tmp/does/not/matter/policy.json" });
    s = press(s, enter);
    expect(s.inputPaths["policy.path"]).toBe(
      "/tmp/does/not/matter/policy.json",
    );
    expect(s.effects).toEqual([]);
    expect(s.draft.inputRevision).toBe(revision);
    s = to(s, "policy.load");
    s = press(s, enter);
    expect(s.effects).toHaveLength(1);
    expect(s.effects[0]).toMatchObject({
      type: "load",
      kind: "policy",
      path: "/tmp/does/not/matter/policy.json",
    });
    expect(s.inputStatus.policy).toMatchObject({ state: "loading", revision });
    // Loading with no typed path is refused without an effect.
    const empty = press(to(screen(start(), "setup"), "pack.load"), enter);
    expect(empty.effects).toEqual([]);
    expect(empty.notice).toMatch(/Type a file path first/);
  });
  it("applies a completed load once, drops stale or foreign completions and keeps the old input on failure", async () => {
    const f = await scratch({
      "floor.json": { schemaVersion: 1, id: "floor", minimumQuality: 90 },
      "other.json": { schemaVersion: 1, id: "other", minimumQuality: 80 },
    });
    const load = async (
      s: UiState,
    ): Promise<{ result: LoadResult; requestId: number }> => {
      const effect = s.effects.at(-1)!;
      if (effect.type !== "load") throw new Error("no load effect");
      return {
        result: await realLoad(effect.kind, effect.path, effect.draft),
        requestId: effect.requestId,
      };
    };
    let s = to(screen(start(), "setup"), "policy.path");
    s = press(s, { input: f.path("floor.json") }, enter);
    s = press(to(s, "policy.load"), enter);
    const { result, requestId } = await load(s);
    // A completion for another request does nothing.
    expect(
      run(s, {
        type: "load-done",
        requestId: requestId + 9,
        kind: "policy",
        result,
      }).draft,
    ).toBe(s.draft);
    const done = run(s, {
      type: "load-done",
      requestId,
      kind: "policy",
      result,
    });
    expect(done.draft.policies.map((p) => p.id)).toEqual(["floor"]);
    expect(done.inputStatus.policy).toMatchObject({
      state: "loaded",
      message: "policy floor",
    });
    // The same completion cannot apply twice.
    expect(
      run(done, { type: "load-done", requestId, kind: "policy", result }).draft,
    ).toBe(done.draft);
    // An edit made while the load was in flight makes the result stale.
    const moved = press(press(s, { input: "[" }), { rightArrow: true });
    const stale = run(moved, {
      type: "load-done",
      requestId,
      kind: "policy",
      result,
    });
    expect(stale.draft.policies).toEqual([]);
    expect(stale.inputStatus.policy).toMatchObject({
      state: "error",
      message: expect.stringMatching(/changed while this loaded/),
    });
    // A failed load leaves the previous validated input untouched.
    const failed = run(done, { type: "focus-to", control: "policy.path" });
    const bad = press(
      failed,
      { ctrl: true, input: "u" },
      { input: f.path("missing.json") },
      enter,
    );
    const attempt = press(to(bad, "policy.load"), enter);
    const failure = run(attempt, {
      type: "load-failed",
      requestId: (attempt.effects.at(-1) as { requestId: number }).requestId,
      kind: "policy",
      message: "Cannot read missing.json.",
    });
    expect(failure.draft).toBe(attempt.draft);
    expect(failure.draft.policies.map((p) => p.id)).toEqual(["floor"]);
    expect(failure.inputStatus.policy).toMatchObject({
      state: "error",
      message: "Cannot read missing.json.",
    });
  });
  it("reorders and removes policy rows by stable id with the winning constraint visible", () => {
    let s = to(
      screen(
        start({
          profile: { app: "web", architecture: "auto" },
          policies: [
            teamPolicy({ preferredArchitecture: "thin" }, "a"),
            teamPolicy({ preferredArchitecture: "modular" }, "b"),
          ],
        }),
        "setup",
      ),
      "policy:a",
    );
    expect(
      s.preview.status === "valid" &&
        s.preview.detail?.effective.profile.architecture,
    ).toBe("thin");
    expect(detailLines(s).about.join(" ")).toMatch(/a: prefers thin/);
    s = press(s, { rightArrow: true });
    expect(s.draft.policies.map((p) => p.id)).toEqual(["b", "a"]);
    expect(focus(s)).toBe("policy:a");
    expect(
      s.preview.status === "valid" &&
        s.preview.detail?.effective.profile.architecture,
    ).toBe("modular");
    s = press(s, { input: "x" });
    expect(s.draft.policies.map((p) => p.id)).toEqual(["b"]);
    expect(controlsFor("setup", s).some((c) => c.id === "policy:a")).toBe(
      false,
    );
    expect(focus(s)).toBe("policy.load");
    // Moving past either end changes nothing.
    s = to(s, "policy:b");
    expect(press(s, { rightArrow: true }).draft).toBe(s.draft);
  });
  it("blocks resolution when a verification env is set without Verify", () => {
    let s = to(screen(start(), "setup"), "databaseEnv");
    s = press(s, { input: "/tmp/db.env" }, enter);
    expect(s.draft.execution.databaseEnv).toBe("/tmp/db.env");
    expect(run(s, { type: "resolve-start" }).notice).toMatch(/needs Verify/);
    expect(run(s, { type: "resolve-start" }).operation.kind).toBe("idle");
    s = press(to(s, "verify"), enter);
    expect(run(s, { type: "resolve-start" }).operation.kind).toBe("resolving");
    expect(
      press(to(s, "databaseEnv.load"), enter).effects.at(-1),
    ).toMatchObject({ type: "load", kind: "databaseEnv", path: "/tmp/db.env" });
  });
});

describe("value text of action rows", () => {
  it("never prints the word undefined for an action that merely shares a prefix with a field", async () => {
    // Found by the real-terminal run: "Reset requirements" showed "undefined".
    const { controlValue } = await import("../src/ui/components/values.js");
    const s = run(start(), { type: "navigate", screen: "advanced" });
    const reset = controlsFor("advanced", s).find((c) => c.id === "req.reset")!;
    expect(controlValue(reset, s)).toBe("Enter →");
    for (const control of controlsFor("advanced", s))
      expect(controlValue(control, s)).not.toMatch(/undefined/);
  });
});
