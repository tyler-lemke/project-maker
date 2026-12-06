import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadInput as realLoad } from "../src/application/inputs.js";
import { controlsFor } from "../src/ui/controls.js";
import { createInitialState, defaultPreviewFor } from "../src/ui/state.js";
import { draftOf } from "./application-fixture.js";
import {
  closeSessions,
  fits,
  KEY,
  session,
  settle,
} from "./fixtures/ink-session.js";

afterEach(closeSessions);
vi.setConfig({ testTimeout: 60000 });
/** Walk the real list with the keyboard until a control is the focused row. */
const focusOn = async (s: ReturnType<typeof session>, label: string) => {
  for (let i = 0; i < 60; i++) {
    if (s.lines().some((l) => l.includes("›") && l.includes(label))) return;
    await s.press(KEY.down);
  }
  throw new Error(`Never focused ${label}:\n${s.frame()}`);
};
const typed = async (s: ReturnType<typeof session>, text: string) => {
  // A few characters per write, like fast typing or a short paste.
  for (let i = 0; i < text.length; i += 6) await s.press(text.slice(i, i + 6));
};

describe("advanced and setup screens at the documented sizes", () => {
  it.each([
    [120, 40],
    [80, 24],
    [60, 24],
    [60, 18],
  ])(
    "fits %ix%i with the focused control, validation and cancel visible on every control",
    async (columns, rows) => {
      const s = session(columns, rows);
      await settle();
      for (const screen of ["advanced", "setup"] as const) {
        await s.press("]");
        const state = createInitialState({
          draft: draftOf(),
          viewport: { columns, rows },
          terminal: { color: true, screenReader: false },
          previewFor: defaultPreviewFor,
          available: ["shape", "advanced", "setup"],
        });
        const count = controlsFor(screen, state).length;
        expect(s.frame()).toContain(
          screen === "advanced" ? "REQUIREMENTS & FEATURES" : "SETUP & INPUTS",
        );
        for (let i = 0; i < count; i++) {
          fits(s, columns, rows);
          expect(
            s.lines().some((l) => l.includes("›")),
            `${screen} control ${i} focus`,
          ).toBe(true);
          expect(s.frame()).toMatch(/q (cancel|quit)/);
          await s.press(KEY.down);
        }
      }
    },
  );
  it("shows the problem, its fields and the corrective edit beside the list when a combination is unsupported", async () => {
    const s = session(100, 30, { draft: draftOf({ profile: { app: "cli" } }) });
    await s.press("]");
    await focusOn(s, "Rendering");
    await s.press(KEY.right); // spa -> ssr: unsupported for a CLI
    expect(s.frame()).toContain("SSR_APP_CONFLICT");
    expect(s.frame()).toContain("requirements.rendering");
    expect(s.frame()).toMatch(/Fix: Set Application/);
    fits(s, 100, 30);
    // The error does not block navigation; the draft stays editable.
    await s.press(KEY.left);
    expect(s.frame()).not.toContain("SSR_APP_CONFLICT");
    expect(s.frame()).toMatch(/✓ cli-typescript/);
  });
  it("toggles features and keeps the preview's feature status visible", async () => {
    const s = session(120, 40, { draft: draftOf({ profile: { app: "web" } }) });
    await s.press("]");
    await focusOn(s, "Feature: uploads");
    await s.press(KEY.enter);
    expect(s.frame()).toContain("[x] selected");
    // The line may wrap inside the pane; both parts stay visible.
    expect(s.frame()).toContain("Preview features: auth (implied),");
    expect(s.frame()).toContain("(explicit)");
    await s.press(KEY.up, KEY.up); // jobs, auth
    expect(s.frame()).toMatch(/› Feature: auth/);
    expect(s.frame()).toMatch(/Included, not selected: Uploads are owner-only/);
    await s.press(" ");
    await s.press(" "); // locked now: refused with the reason
    expect(s.frame()).toMatch(/uploads require.*auth/i);
  });
});

describe("explicit input loading through the interface", () => {
  it("reads nothing while typing or navigating and exactly one file on Load, then reports it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pm-ui-load-"));
    const policyPath = join(dir, "floor.json");
    await writeFile(
      policyPath,
      JSON.stringify({ schemaVersion: 1, id: "floor", minimumQuality: 90 }),
    );
    const reads: string[] = [];
    const s = session(120, 40, {
      draft: draftOf({ profile: { quality: 20 } }),
      loadInput: (kind, path, draft) => {
        reads.push(`${kind}:${path}`);
        return realLoad(kind, path, draft);
      },
    });
    await s.press("]", "]"); // setup
    await focusOn(s, "Policy file");
    await typed(s, policyPath);
    await s.press(KEY.enter);
    expect(reads).toEqual([]);
    // Move around, change screens, resize: still no read.
    await s.press("[", "]");
    await s.resize({ columns: 80, rows: 24 });
    expect(reads).toEqual([]);
    await s.resize({ columns: 120, rows: 40 });
    // Down to Load and activate it once.
    for (let i = 0; i < 20 && !/› {3}Load/.test(s.frame()); i++)
      await s.press(KEY.down);
    expect(s.frame()).toMatch(/› {3}Load/);
    await s.press(KEY.enter);
    await settle();
    await settle();
    expect(reads).toEqual([`policy:${policyPath}`]);
    expect(s.frame()).toMatch(/Policies: floor/);
    expect(s.frame()).toMatch(/Quality 20 → 90 by policy/);
    // A second Enter on Load reads again only because the user asked again.
    await s.press(KEY.enter);
    await settle();
    expect(reads).toHaveLength(2);
    expect(s.frame()).toMatch(/Not loaded: Policy floor is already loaded/);
    // The duplicate failed; the previous policy list is intact.
    expect(s.frame()).toMatch(/Policies: floor/);
  });
  it("keeps the previous input when a load fails and shows why, without file contents", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pm-ui-load-bad-"));
    const bad = join(dir, "bad.json");
    await writeFile(
      bad,
      '{"schemaVersion":1,"id":"x","hook":"super-secret-do-not-show"}',
    );
    const s = session(120, 40, { draft: draftOf() });
    await s.press("]", "]");
    for (let i = 0; i < 16; i++) await s.press(KEY.down);
    await typed(s, bad);
    await s.press(KEY.enter);
    for (let i = 0; i < 20 && !/› {3}Load/.test(s.frame()); i++)
      await s.press(KEY.down);
    await s.press(KEY.enter);
    await settle();
    await settle();
    expect(s.frame()).toMatch(/Not loaded:/);
    expect(s.frame()).toContain("The previous input is unchanged");
    expect(s.frame()).not.toContain("super-secret-do-not-show");
    expect(s.frame()).not.toMatch(/Policy 1:/);
  });
  it("never renders verification env values, only a reference and checked marker", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pm-ui-env-"));
    const env = join(dir, "db.env");
    const secret = "UI-Secret-Value-31337";
    await writeFile(
      env,
      `DATABASE_URL=postgres://user:${secret}@localhost/disposable\nBETTER_AUTH_SECRET=${secret}\n`,
    );
    const s = session(120, 40, { draft: draftOf() });
    await s.press("]", "]");
    await focusOn(s, "Verification env file");
    await typed(s, env);
    await s.press(KEY.enter); // commits the path and moves to the next control
    await focusOn(s, "Check env reference");
    await s.press(KEY.enter);
    await settle();
    await settle();
    await focusOn(s, "Verification env file");
    expect(
      s.lines().some((l) => /Verification env file\s+✓ checked/.test(l)),
    ).toBe(true);
    expect(s.frame()).toMatch(/Checked: .*sha256/);
    expect(s.frame()).toMatch(/values are never shown/i);
    expect(s.frame()).not.toContain(secret);
    expect(s.frame()).not.toContain("postgres://");
    // Resolving is refused until Verify is on, and the reason is shown.
    expect(s.outcomes).toEqual([]);
  });
  it("keeps long and wide paths inside the terminal", async () => {
    const s = session(60, 24, { draft: draftOf() });
    await s.press("]", "]");
    await focusOn(s, "Output folder");
    await typed(s, "/一二三/" + "long-segment/".repeat(4) + "日本語");
    await s.press(KEY.enter);
    fits(s, 60, 24);
  });
});
