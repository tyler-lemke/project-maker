import { execFile } from "node:child_process";
import { PassThrough, Writable } from "node:stream";
import { resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { promisify } from "node:util";
import { render } from "ink";
import { afterEach, describe, expect, it } from "vitest";
import { fieldLabels } from "../src/ui/fields.js";
import { WorkbenchApp } from "../src/ui/app.js";
import {
  closeSessions,
  fits,
  KEY,
  session,
  settle,
} from "./fixtures/ink-session.js";
import { draftOf } from "./application-fixture.js";

const execute = promisify(execFile);
afterEach(closeSessions);
describe("documented terminal sizes", () => {
  it.each([
    [120, 40],
    [80, 24],
    [60, 24],
  ])(
    "fits %ix%i with the focused control, summary and cancel action visible at every focus",
    async (columns, rows) => {
      const s = session(columns, rows);
      await settle();
      expect(s.frame()).toContain("YOUR STARTING POINT");
      expect(s.frame()).toContain("q cancel");
      const order = [
        "app",
        "dataGB",
        "users",
        "lifetimeMonths",
        "quality",
        "teamSize",
        "architecture",
        "cloud",
        "review",
        "name",
        "app",
      ] as const;
      for (const id of order) {
        fits(s, columns, rows);
        const focused = s.lines().find((l) => l.includes("›"));
        expect(focused, `focus ${id} must be drawn`).toBeDefined();
        expect(s.frame()).toContain(fieldLabels[id]);
        expect(s.frame()).toMatch(new RegExp(`› ${fieldLabels[id]}`));
        await s.press(KEY.down);
      }
      await s.press("p");
      expect(s.frame()).toContain("READY TO CREATE");
      fits(s, columns, rows);
      expect(s.frame()).toMatch(/Esc back/);
    },
  );
  it.each([
    [59, 30],
    [80, 17],
    [40, 10],
  ])(
    "shows resize and exit guidance at %ix%i and changes nothing until it grows",
    async (columns, rows) => {
      const s = session(columns, rows);
      await settle();
      expect(s.frame()).toContain("Terminal too small");
      expect(s.frame()).toContain("60×18");
      expect(s.frame()).toContain("Esc or q");
      await s.press(KEY.down, KEY.right, "p", "x", KEY.enter);
      expect(s.frame()).toContain("Terminal too small");
      expect(s.outcomes).toEqual([]);
      await s.resize({ columns: 100, rows: 30 });
      expect(s.frame()).toContain("YOUR STARTING POINT");
      // Application is still the first choice: nothing changed invisibly.
      expect(s.frame()).toContain("Full-stack web");
      await s.resize({ columns: 50 });
      await s.press("q");
      await s.exited;
      expect(s.outcomes).toEqual([{ kind: "cancel" }]);
    },
  );
  it("handles row-only and column-only resizes without changing intent or hiding the focus", async () => {
    const s = session(100, 30);
    await s.press(
      KEY.down,
      KEY.down,
      KEY.down,
      KEY.down,
      KEY.down,
      KEY.down,
      KEY.down,
    );
    expect(s.frame()).toMatch(/› Hosting|› Architecture|› Team size/);
    const label = s
      .lines()
      .find((l) => l.includes("›"))!
      .replace(/\s+/g, " ");
    for (const next of [
      { rows: 18 },
      { columns: 60 },
      { rows: 24 },
      { columns: 120, rows: 40 },
      { columns: 78 },
    ]) {
      await s.resize(next);
      fits(s, s.stdout.columns!, s.stdout.rows!);
      expect(s.lines().some((l) => l.includes("›"))).toBe(true);
    }
    await s.resize({ columns: 100, rows: 30 });
    expect(
      s
        .lines()
        .find((l) => l.includes("›"))!
        .replace(/\s+/g, " "),
    ).toBe(label);
    // The same selected intent comes out regardless of the resizing.
    await s.press("p", KEY.enter);
    expect(s.outcomes).toHaveLength(1);
    expect(s.outcomes[0]).toMatchObject({ kind: "submit" });
  });
  it("releases the resize subscription when the app exits", async () => {
    const s = session(100, 30);
    await settle();
    expect(s.stdout.listenerCount("resize")).toBeGreaterThan(0);
    await s.press("q");
    await s.exited;
    s.close();
    expect(s.stdout.listenerCount("resize")).toBe(0);
  });
});

describe("keyboard behavior through real input events", () => {
  it("edits the name with a retained error, Escape restoring and q staying printable", async () => {
    const s = session(100, 30);
    await s.press(KEY.up); // app -> name
    await s.press("q", "Q");
    expect(s.outcomes).toEqual([]);
    expect(s.frame()).toContain("my-appqQ▏");
    expect(s.frame()).toMatch(/lowercase letters/);
    await s.press(KEY.enter);
    expect(s.frame()).toContain("my-appqQ▏");
    expect(s.outcomes).toEqual([]);
    await s.press(KEY.esc);
    expect(s.frame()).toContain("my-app");
    expect(s.frame()).not.toContain("my-appq");
    expect(s.outcomes).toEqual([]);
    // Ctrl+U then a valid name commits on Enter and moves on.
    await s.press(KEY.ctrlU, "shopfront", KEY.enter);
    expect(s.frame()).toContain("shopfront");
    await s.press("p");
    expect(s.frame()).toContain("shopfront/");
  });
  it("keeps long errors, wide characters and combining marks inside the terminal", async () => {
    for (const [columns, rows] of [
      [80, 24],
      [60, 24],
    ] as const) {
      const s = session(columns, rows);
      await s.press(
        KEY.up,
        KEY.ctrlU,
        "日本語のアプリケーション名",
        "ééé",
        "😀😀",
      );
      expect(s.frame()).toMatch(/!/);
      fits(s, columns, rows);
      await s.press(KEY.ctrlU, "x".repeat(200));
      fits(s, columns, rows);
    }
  });
  it("Ctrl+C cancels at any time and completion happens once", async () => {
    const s = session(100, 30);
    await s.press(KEY.up, "typing", KEY.ctrlC);
    await s.exited;
    expect(s.outcomes).toEqual([{ kind: "cancel" }]);
    const t = session(100, 30);
    await t.press("p", KEY.enter, KEY.enter, KEY.enter, "q");
    await t.exited;
    expect(t.outcomes).toHaveLength(1);
    expect(t.outcomes[0]).toMatchObject({ kind: "submit" });
  });
  it("shows an invalid draft's problem and stale result, and refuses to open review", async () => {
    const s = session(100, 30, {
      draft: draftOf({
        profile: { app: "web" },
        explicitRequirements: { rendering: "ssr" },
      }),
    });
    await s.press(KEY.right); // web -> mobile: SSR no longer applies
    expect(s.frame()).toContain("PROBLEM · SSR_APP_CONFLICT");
    expect(s.frame()).toContain("Last valid result (stale)");
    expect(s.frame()).toContain("requirements.rendering");
    await s.press("p");
    expect(s.frame()).toContain("Fix the highlighted problem");
    expect(s.frame()).not.toContain("READY TO CREATE");
    await s.press(KEY.left);
    expect(s.frame()).toContain("web-next");
  });
});

describe("lifecycle", () => {
  it("exits and releases listeners even when the completion callback throws", async () => {
    const stdin = Object.assign(new PassThrough(), {
      isTTY: true,
      setRawMode: () => stdin,
      ref: () => stdin,
      unref: () => stdin,
    });
    const stdout = Object.assign(new Writable({ write: (_c, _e, d) => d() }), {
      columns: 100,
      rows: 30,
      isTTY: true,
    });
    const instance = render(
      <WorkbenchApp
        draft={draftOf()}
        onDone={() => {
          throw new Error("caller failed");
        }}
      />,
      {
        stdin: stdin as never,
        stdout: stdout as never,
        debug: true,
        patchConsole: false,
        exitOnCtrlC: false,
      },
    );
    const settled = instance.waitUntilExit().then(
      () => "exited",
      () => "exited",
    );
    await settle();
    stdin.write("q");
    expect(
      await Promise.race([
        settled,
        new Promise((r) => setTimeout(() => r("hung"), 3000)),
      ]),
    ).toBe("exited");
    instance.cleanup();
    expect(stdout.listenerCount("resize")).toBe(0);
    stdin.destroy();
    stdout.destroy();
  });
});

describe("terminal modes", () => {
  it("renders linear, border-free screen-reader text that announces the focused control once", async () => {
    const s = session(100, 30, { screenReader: true });
    await settle();
    expect(s.frame()).toContain("Control 2 of 10: Application");
    for (const decoration of ["━", "●", "╭", "│", "›"])
      expect(s.frame()).not.toContain(decoration);
    await s.press(KEY.down);
    expect(s.frame()).toContain("Control 3 of 10: Persisted data");
    expect(s.frame().match(/Control \d+ of/g)).toHaveLength(1);
    await s.press(KEY.up, KEY.up, "X");
    expect(s.frame()).toMatch(/editing, text my-appX/);
    expect(s.frame()).toMatch(/Problem: Use 1–64 lowercase/);
    fits(s, 100, 30);
    // p is printable while a text control is focused; leave it first.
    await s.press(KEY.esc, KEY.tab, "p");
    expect(s.frame()).toContain("Review");
    await s.press("q");
    await s.exited;
  });
  it("emits color only when allowed and always keeps the focus marker as text", async () => {
    const frame = async (env: Record<string, string>) => {
      const { stdout } = await execute(
        process.execPath,
        ["--import", "tsx", resolve("tests/fixtures/render-frame.tsx")],
        { env: { PATH: process.env.PATH, FORCE_COLOR: "3", ...env } },
      );
      return JSON.parse(stdout) as string;
    };
    // eslint-disable-next-line no-control-regex
    const colorCodes = /\u001b\[(?:3[0-79]|4[0-79]|9[0-7]|38;|48;)/;
    const colored = await frame({});
    expect(colored).toMatch(colorCodes);
    const plain = await frame({ NO_COLOR: "1" });
    expect(plain).not.toMatch(colorCodes);
    for (const output of [colored, plain]) {
      const text = stripVTControlCharacters(output);
      expect(text).toContain("› Application");
      expect(text).toContain("YOUR STARTING POINT");
    }
  }, 30000);
});
