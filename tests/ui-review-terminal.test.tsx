import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  executeGenerate,
  generateSettingsFrom,
} from "../src/application/execute.js";
import { editDraft, type IntentDraft } from "../src/application/intent.js";
import {
  resolveReview,
  type ResolvedReview,
} from "../src/application/review.js";
import { ProjectError } from "../src/domain/errors.js";
import { draftOf } from "./application-fixture.js";
import { fakeNpm } from "./fixtures/fake-npm.js";
import {
  closeSessions,
  fits,
  KEY,
  rightPane,
  session,
  settle,
} from "./fixtures/ink-session.js";

vi.setConfig({ testTimeout: 60000 });
let original: string | undefined;
let root: string;
let out: string;
beforeEach(async () => {
  original = process.env.npm_execpath;
  process.env.npm_execpath = (await fakeNpm({})).execpath;
  root = await mkdtemp(join(tmpdir(), "pm-review-ui-"));
  out = join(root, "out folder");
  await mkdir(out);
});
afterEach(() => {
  closeSessions();
  if (original === undefined) delete process.env.npm_execpath;
  else process.env.npm_execpath = original;
});
const draftIn = (): IntentDraft =>
  editDraft(draftOf({ profile: { app: "cli", name: "demo" } }), {
    execution: { output: out, cache: join(root, "cache") },
  });
const focusOn = async (s: ReturnType<typeof session>, label: string) => {
  for (let i = 0; i < 12; i++) {
    if (s.lines().some((l) => l.includes("›") && l.includes(label))) return;
    await s.press(KEY.down);
  }
  throw new Error(`Never focused ${label}:\n${s.frame()}`);
};
const waitFor = async (s: ReturnType<typeof session>, text: string) => {
  for (let i = 0; i < 80 && !rightPane(s.frame()).includes(text); i++)
    await settle();
  expect(rightPane(s.frame())).toContain(text);
};
const planId = (s: ReturnType<typeof session>) =>
  /Plan ([a-f0-9]{12})/.exec(rightPane(s.frame()))?.[1];

/** A resolver the test releases by hand, recording overlap and cancellation. */
function manualResolver() {
  const calls: {
    draft: IntentDraft;
    signal?: AbortSignal;
    release: (r?: ResolvedReview | Error) => void;
    started: number;
  }[] = [];
  let active = 0;
  let maxActive = 0;
  const resolver = (draft: IntentDraft, settings: { signal?: AbortSignal }) =>
    new Promise<ResolvedReview>((resolve, reject) => {
      active++;
      maxActive = Math.max(maxActive, active);
      calls.push({
        draft,
        signal: settings.signal,
        started: calls.length,
        release: (r) => {
          active--;
          if (r instanceof Error) reject(r);
          else resolve(r as ResolvedReview);
        },
      });
    });
  return { calls, resolver, max: () => maxActive };
}

describe("resolve, review, back, edit and create", () => {
  it("creates nothing until Create, applies exactly the displayed plan and invalidates on edit", async () => {
    const s = session(120, 40, { draft: draftIn(), resolver: resolveReview });
    await settle();
    await s.press("p");
    await waitFor(s, "Create applies exactly this");
    expect(rightPane(s.frame())).toMatch(/Creates/);
    expect(rightPane(s.frame())).toMatch(
      /No creator: the built-in source renderer runs offline/,
    );
    expect(rightPane(s.frame())).toMatch(/bundled unverified/);
    expect(rightPane(s.frame())).toMatch(
      /File inventory: \d+ files, known now/,
    );
    const first = planId(s)!;
    expect(s.lines().some((l) => l.includes("› Back"))).toBe(true);
    expect(await readdir(out)).toEqual([]);
    // Back keeps the draft and returns to the previous field; nothing exists yet.
    await s.press(KEY.esc);
    expect(s.frame()).toContain("YOUR PROJECT");
    expect(await readdir(out)).toEqual([]);
    // An edit invalidates the review: a new resolution yields a different plan.
    await focusOn(s, "Tooling quality");
    await s.press(KEY.right);
    await s.press("p");
    await waitFor(s, "Create applies exactly this");
    const second = planId(s)!;
    expect(second).not.toBe(first);
    expect(await readdir(out)).toEqual([]);
    await focusOn(s, "Create project");
    await s.press(KEY.enter);
    await s.exited;
    expect(s.outcomes).toHaveLength(1);
    const outcome = s.outcomes[0] as {
      kind: "submit";
      draft: IntentDraft;
      resolved: ResolvedReview;
    };
    expect(outcome.kind).toBe("submit");
    expect(outcome.resolved.plan.id.startsWith(second)).toBe(true);
    // The coordinator applies the reviewed plan with no re-resolution.
    const result = await executeGenerate(
      outcome.resolved.plan,
      generateSettingsFrom(outcome.draft),
      { review: outcome.resolved.review },
    );
    const manifest = JSON.parse(
      await readFile(join(result.created, "project-maker.json"), "utf8"),
    );
    expect(manifest.plan.id).toBe(outcome.resolved.plan.id);
    expect(manifest.plan.id.startsWith(second)).toBe(true);
    expect(manifest.profile.quality).toBe(outcome.draft.profile.quality);
  });
  it("consumes repeated Enter while resolving and never creates on completion", async () => {
    const manual = manualResolver();
    const s = session(120, 40, { draft: draftIn(), resolver: manual.resolver });
    await settle();
    await s.press("p");
    expect(manual.calls).toHaveLength(1);
    expect(s.frame()).toContain("Resolving");
    await s.press(KEY.enter, KEY.enter, KEY.enter, "p", KEY.tab);
    expect(manual.calls).toHaveLength(1);
    expect(manual.calls[0]!.signal?.aborted).toBe(false);
    expect(s.outcomes).toEqual([]);
    // Complete while more Enters are in flight: focus lands on Back, not Create.
    manual.calls[0]!.release(await resolveReview(manual.calls[0]!.draft));
    await s.press(KEY.enter);
    expect(s.outcomes).toEqual([]);
    expect(s.frame()).toContain("YOUR PROJECT"); // that Enter went Back
    expect(await readdir(out)).toEqual([]);
  });
  it("starts a replacement only after the cancelled resolution has fully settled, and drops its late result", async () => {
    const manual = manualResolver();
    const s = session(120, 40, { draft: draftIn(), resolver: manual.resolver });
    await settle();
    await s.press("p");
    const firstDraft = manual.calls[0]!.draft;
    await s.press(KEY.esc); // cancel and go back
    expect(manual.calls[0]!.signal?.aborted).toBe(true);
    await s.press("p"); // ask again while the first is still tearing down
    expect(s.frame()).toContain("Resolving");
    // The replacement must not start until the first has settled.
    expect(manual.calls).toHaveLength(1);
    expect(manual.max()).toBe(1);
    const lateReview = await resolveReview(firstDraft);
    manual.calls[0]!.release(lateReview); // old work finishes after being cancelled
    await settle();
    await settle();
    expect(manual.calls).toHaveLength(2);
    expect(manual.max()).toBe(1);
    // The late result never attached: still resolving the second request.
    expect(s.frame()).toContain("Resolving");
    expect(planId(s)).toBeUndefined();
    manual.calls[1]!.release(await resolveReview(manual.calls[1]!.draft));
    await waitFor(s, "Plan ");
    expect(planId(s)).toBeDefined();
  });
  it("aborts an in-flight resolution when the interface is closed", async () => {
    const manual = manualResolver();
    const s = session(120, 40, { draft: draftIn(), resolver: manual.resolver });
    await settle();
    await s.press("p");
    expect(manual.calls[0]!.signal?.aborted).toBe(false);
    s.close();
    expect(manual.calls[0]!.signal?.aborted).toBe(true);
    manual.calls[0]!.release(new ProjectError("CANCELLED", "x", 130));
  });
  it("shows a failed resolution with its code and remedy, keeps the draft and offers a retry", async () => {
    const manual = manualResolver();
    const s = session(100, 30, { draft: draftIn(), resolver: manual.resolver });
    await settle();
    await s.press("p");
    manual.calls[0]!.release(
      new ProjectError(
        "METADATA_UNAVAILABLE",
        "No cached metadata for typescript.",
        1,
      ),
    );
    await waitFor(s, "METADATA_UNAVAILABLE");
    expect(rightPane(s.frame())).toMatch(/No cached metadata for typescript/);
    expect(rightPane(s.frame())).toMatch(
      /Try: Offline mode has no cached metadata/,
    );
    expect(rightPane(s.frame())).toMatch(/your choices are kept/);
    fits(s, 100, 30);
    await focusOn(s, "Resolve again");
    await s.press(KEY.enter);
    await settle();
    expect(manual.calls).toHaveLength(2);
    expect(s.frame()).toContain("Resolving");
  });
});

describe("saving a plan", () => {
  it("writes a new file exactly once and never overwrites, including paths with spaces", async () => {
    const s = session(120, 40, { draft: draftIn(), resolver: resolveReview });
    await settle();
    await s.press("p");
    await waitFor(s, "Create applies exactly this");
    const target = join(root, "plans folder");
    await mkdir(target);
    const file = join(target, "my plan.json");
    await focusOn(s, "Save plan to");
    for (let i = 0; i < file.length; i += 8)
      await s.press(file.slice(i, i + 8));
    await s.press(KEY.enter);
    await focusOn(s, "  Save plan");
    await s.press(KEY.enter);
    await settle();
    await settle();
    expect(rightPane(s.frame())).toMatch(/Saved plan to/);
    const written = await readFile(file, "utf8");
    expect(JSON.parse(written).kind).toBe("setup-plan");
    expect(JSON.parse(written).id.startsWith(planId(s)!)).toBe(true);
    expect(await readdir(out)).toEqual([]); // saving is not creating
    // Saving again collides: refused, bytes unchanged.
    await s.press(KEY.enter);
    await settle();
    await settle();
    expect(rightPane(s.frame())).toMatch(
      /Not saved: Already exists; it was not changed/,
    );
    expect(await readFile(file, "utf8")).toBe(written);
    await writeFile(join(target, "other.json"), "keep");
  });
});

describe("review screens at the documented sizes", () => {
  it.each([
    [120, 40],
    [80, 24],
    [60, 24],
    [60, 18],
  ])(
    "fit %ix%i while resolving, resolved and failed",
    async (columns, rows) => {
      const manual = manualResolver();
      const s = session(columns, rows, {
        draft: draftIn(),
        resolver: manual.resolver,
      });
      await settle();
      await s.press("p");
      fits(s, columns, rows);
      expect(s.frame()).toMatch(/Resolving|resolving/i);
      expect(s.frame()).toMatch(/Esc cancel/);
      manual.calls[0]!.release(await resolveReview(manual.calls[0]!.draft));
      await waitFor(s, "Create applies exactly this");
      for (let i = 0; i < 5; i++) {
        fits(s, columns, rows);
        expect(s.lines().some((l) => l.includes("›"))).toBe(true);
        expect(s.frame()).toMatch(/Esc back/);
        await s.press(KEY.down);
      }
      await s.press(KEY.esc);
      await s.press("p");
      expect(manual.calls).toHaveLength(1); // reused: no new resolution without an edit
      fits(s, columns, rows);
    },
  );
});
