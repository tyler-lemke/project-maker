import { afterEach, describe, expect, it, vi } from "vitest";
import { assessEvidence } from "../src/application/evidence.js";
import { editDraft } from "../src/application/intent.js";
import { draftOf } from "./application-fixture.js";
import {
  closeSessions,
  fits,
  KEY,
  rightPane,
  session,
  settle,
} from "./fixtures/ink-session.js";
import { promoteFor } from "./fixtures/promoted.js";

afterEach(closeSessions);
vi.setConfig({ testTimeout: 60000 });
const focusOn = async (s: ReturnType<typeof session>, label: string) => {
  for (let i = 0; i < 40; i++) {
    if (s.lines().some((l) => l.includes("›") && l.includes(label))) return;
    await s.press(KEY.down);
  }
  throw new Error(`Never focused ${label}:\n${s.frame()}`);
};
const toScreen = async (s: ReturnType<typeof session>, title: string) => {
  for (let i = 0; i < 6 && !s.frame().includes(title); i++) await s.press("]");
  expect(s.frame()).toContain(title);
};

describe("compare and recipe screens", () => {
  it.each([
    [120, 40],
    [80, 24],
    [60, 24],
    [60, 18],
  ])(
    "fit %ix%i with the focused row, tradeoffs and cancel visible",
    async (columns, rows) => {
      const s = session(columns, rows, {
        draft: draftOf({
          profile: { app: "api", architecture: "microservices" },
        }),
      });
      await settle();
      await toScreen(s, "COMPARE CHOICES");
      for (let i = 0; i < 3; i++) {
        fits(s, columns, rows);
        expect(s.lines().some((l) => l.includes("›"))).toBe(true);
        expect(s.frame()).toMatch(/q (cancel|quit)/);
        await s.press(KEY.down);
      }
      await s.press("]");
      expect(s.frame()).toContain("RECIPES & EVIDENCE");
      for (let i = 0; i < 2; i++) {
        fits(s, columns, rows);
        await s.press(KEY.down);
      }
      await s.press(KEY.right, KEY.right);
      fits(s, columns, rows);
    },
  );
  it("selects a choice with the keyboard, keeps a literal pack, revalidates and returns from review", async () => {
    const draft = draftOf({
      profile: { app: "web" },
      pack: {
        schemaVersion: 1,
        recipe: "web-thin",
        files: [{ path: "NOTES.md", content: "x" }],
      },
    });
    const s = session(120, 40, { draft });
    await toScreen(s, "COMPARE CHOICES");
    await focusOn(s, "Modular monolith");
    expect(rightPane(s.frame())).toMatch(/Conflicts with your loaded input/);
    expect(rightPane(s.frame())).toMatch(
      /Still selectable; nothing is removed/,
    );
    expect(rightPane(s.frame())).toMatch(/Cost drivers:/);
    expect(s.frame()).not.toMatch(/[$%]/);
    await s.press(KEY.enter);
    // The conflict is reported, the pack stays, and review is refused.
    expect(s.frame()).toContain("PACK_RECIPE_MISMATCH");
    await s.press("p");
    expect(s.frame()).toMatch(/Fix the highlighted problem before review/);
    expect(s.frame()).not.toContain("READY TO CREATE");
    // Reverse the choice: valid again, review opens, Back restores the same focus.
    await focusOn(s, "Thin monolith");
    await s.press(KEY.enter);
    expect(s.frame()).not.toContain("PACK_RECIPE_MISMATCH");
    await s.press("p");
    expect(s.frame()).toContain("READY TO CREATE");
    await s.press(KEY.esc);
    expect(s.frame()).toContain("COMPARE CHOICES");
    expect(s.lines().some((l) => l.includes("›"))).toBe(true);
  });
  it("shows why a choice is excluded and never selects it", async () => {
    const s = session(120, 40, {
      draft: draftOf({
        profile: { app: "cli" },
        policies: [
          { schemaVersion: 1, id: "only-vite", allowedAdapters: ["vite"] },
        ],
      }),
    });
    await toScreen(s, "COMPARE CHOICES");
    expect(s.frame()).toContain("Excluded: Current recommendation");
    expect(rightPane(s.frame())).toMatch(
      /only-vite does not allow setup adapter builtin/,
    );
    expect(rightPane(s.frame())).toMatch(
      /Fix: Choose an adapter the policies allow/,
    );
    await s.press(KEY.down, KEY.enter);
    expect(s.outcomes).toEqual([]);
  });
});

describe("evidence on the recipe screen", () => {
  const goToRead = async (s: ReturnType<typeof session>) => {
    await toScreen(s, "RECIPES & EVIDENCE");
    await focusOn(s, "Read local evidence");
  };
  it("reads nothing until asked and then exactly once, reporting applicable evidence with its stages", async () => {
    const draft = draftOf({ profile: { app: "cli" } });
    const { cache } = await promoteFor(draft);
    const reads: string[] = [];
    const s = session(120, 40, {
      draft: editDraft(draft, { execution: { cache } }),
      readEvidence: (d, c) => {
        reads.push(String(c));
        return assessEvidence(d, c);
      },
    });
    await goToRead(s);
    await s.press(KEY.up, KEY.right, KEY.left); // browsing recipes reads nothing
    expect(reads).toEqual([]);
    expect(rightPane(s.frame())).toMatch(/Execution evidence: not read/);
    await s.press(KEY.down, KEY.enter);
    await settle();
    await settle();
    expect(reads).toEqual([cache]);
    expect(rightPane(s.frame())).toMatch(
      /Execution evidence: cli-typescript · tested 2026-10-05/,
    );
    expect(rightPane(s.frame())).toMatch(
      /Stages: creator omitted|Stages: .*source passed/,
    );
    expect(rightPane(s.frame())).toMatch(/browser not-run/);
    expect(rightPane(s.frame())).not.toMatch(/does not apply/);
  });
  it("says evidence for another scope does not apply and lists the reasons", async () => {
    const promoted = draftOf({ profile: { app: "cli" } });
    const { cache } = await promoteFor(promoted);
    const mine = editDraft(draftOf({ profile: { app: "api" } }), {
      execution: { cache },
    });
    const s = session(120, 40, { draft: mine });
    await goToRead(s);
    await s.press(KEY.enter);
    await settle();
    await settle();
    expect(rightPane(s.frame())).toMatch(
      /Promoted evidence does not apply to this project/,
    );
    expect(rightPane(s.frame())).toMatch(
      /Evidence is for recipe cli-typescript/,
    );
    expect(rightPane(s.frame())).toMatch(/for another scope, informational/);
    fits(s, 120, 40);
  });
  it("distinguishes a missing record from a damaged one and a failed read", async () => {
    const empty = session(120, 40, {
      draft: draftOf({
        profile: { app: "cli" },
        execution: { cache: "/nonexistent/pm-cache-for-test" },
      }),
    });
    await goToRead(empty);
    await empty.press(KEY.enter);
    await settle();
    await settle();
    expect(rightPane(empty.frame())).toMatch(/No promoted evidence recorded/);
    const failing = session(120, 40, {
      draft: draftOf({ profile: { app: "cli" } }),
      readEvidence: () =>
        Promise.reject(new Error("Cache is unreadable\u001b[31m now")),
    });
    await goToRead(failing);
    await failing.press(KEY.enter);
    await settle();
    await settle();
    expect(rightPane(failing.frame())).toMatch(
      /could not be read \(Cache is unreadable[^)]* now\)/,
    );
    expect(failing.frame()).not.toContain("\u001b");
  });
  it("shows the unverifiable stages on the review screen before anything is generated", async () => {
    const s = session(120, 40, {
      draft: draftOf({ profile: { app: "mobile" } }),
    });
    await s.press("p");
    expect(s.frame()).toContain("READY TO CREATE");
    expect(s.frame()).toMatch(/Not verified here: .*browser.*native/);
    const web = session(100, 30, {
      draft: draftOf({ profile: { app: "web" } }),
    });
    await web.press("p");
    expect(web.frame()).toMatch(/Not verified here: .*browser/);
    fits(web, 100, 30);
  });
});
