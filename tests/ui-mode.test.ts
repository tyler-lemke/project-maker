import { execFile } from "node:child_process";
import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { resolveUiMode, type TerminalFacts } from "../src/cli/ui-mode.js";
import { cellWidth, clipCells, wrapCells } from "../src/ui/text.js";

const tty: TerminalFacts = {
  stdinTTY: true,
  stdoutTTY: true,
  rawMode: true,
  term: "xterm-256color",
};
const none: TerminalFacts = {
  stdinTTY: false,
  stdoutTTY: false,
  rawMode: false,
};

describe("--ui resolution", () => {
  const ok = (options: object, terminal: TerminalFacts) =>
    resolveUiMode(options, terminal);
  const fails = (options: object, terminal: TerminalFacts) => {
    try {
      resolveUiMode(options, terminal);
    } catch (error) {
      return error as { code: string; exitCode: number; message: string };
    }
    throw new Error("expected a failure");
  };
  it("keeps the existing defaults for auto", () => {
    expect(ok({}, tty)).toBe("interactive");
    expect(ok({ ui: "auto" }, tty)).toBe("interactive");
    expect(ok({ yes: true }, tty)).toBe("headless");
    expect(ok({ dryRun: true }, none)).toBe("headless");
    expect(ok({ yes: true, json: true }, none)).toBe("headless");
    expect(fails({ json: true }, tty)).toMatchObject({
      code: "JSON_REQUIRES_NONINTERACTIVE",
      exitCode: 2,
    });
  });
  it("never generates from defaults merely because a terminal is missing", () => {
    for (const terminal of [
      none,
      { ...tty, stdinTTY: false },
      { ...tty, stdoutTTY: false },
      { ...tty, rawMode: false },
    ])
      expect(fails({}, terminal)).toMatchObject({
        code: "TERMINAL_REQUIRED",
        exitCode: 2,
      });
    expect(fails({}, { ...tty, term: "dumb" }).message).toMatch(
      /TERM=dumb[\s\S]*--yes/,
    );
    expect(fails({ ui: "ink" }, none)).toMatchObject({
      code: "TERMINAL_REQUIRED",
    });
  });
  it("rejects explicit Ink combined with any headless flag on every terminal, before effects", () => {
    for (const flag of ["yes", "dryRun", "json"])
      for (const terminal of [tty, none])
        expect(fails({ ui: "ink", [flag]: true }, terminal)).toMatchObject({
          code: "UI_MODE_CONFLICT",
          exitCode: 2,
        });
    expect(ok({ ui: "ink" }, tty)).toBe("interactive");
  });
  it("makes plain headless-only and rejects unknown modes", () => {
    expect(ok({ ui: "plain", yes: true }, none)).toBe("headless");
    expect(ok({ ui: "plain", dryRun: true, json: true }, none)).toBe(
      "headless",
    );
    expect(fails({ ui: "plain" }, tty)).toMatchObject({
      code: "TERMINAL_REQUIRED",
    });
    expect(fails({ ui: "fancy" }, tty)).toMatchObject({
      code: "INVALID_UI",
      exitCode: 2,
    });
    expect(fails({ ui: 3 }, tty)).toMatchObject({ code: "INVALID_UI" });
  });
});

describe("the real command line", () => {
  const execute = promisify(execFile);
  const run = (args: string[]) =>
    execute(process.execPath, [
      "--import",
      "tsx",
      resolve("src/cli/main.ts"),
      ...args,
    ]).then(
      (r) => ({ code: 0, ...r }),
      (e: { code: number; stdout: string; stderr: string }) => e,
    );
  it("fails an explicit Ink request that conflicts with headless flags before reading any input", async () => {
    const out = await mkdtemp(join(tmpdir(), "pm-ui-"));
    for (const flags of [
      ["--yes"],
      ["--dry-run"],
      ["--json"],
      ["--yes", "--json"],
    ]) {
      // These inputs would fail differently if anything were read first.
      const result = await run([
        "new",
        "x",
        "--ui",
        "ink",
        ...flags,
        "--catalog",
        "/no/such/catalog.json",
        "--profile",
        "/no/such.json",
        "--output",
        out,
        "--json",
      ]);
      expect(result.code).toBe(2);
      expect(result.stdout).toBe("");
      expect(JSON.parse(result.stderr.trim()).error.code).toBe(
        "UI_MODE_CONFLICT",
      );
    }
    expect(await readdir(out)).toEqual([]);
  }, 60000);
  it("requires a terminal for interactive modes and explains the headless flags", async () => {
    for (const args of [
      ["new"],
      ["new", "--ui", "ink"],
      ["new", "--ui", "plain"],
      ["new", "--ui", "auto", "--screen-reader"],
    ]) {
      const result = await run(args);
      expect(result.code).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr).toMatch(/--yes[\s\S]*--dry-run/);
    }
    const bogus = await run(["new", "--ui", "fancy", "--json"]);
    expect(JSON.parse(bogus.stderr.trim()).error.code).toBe("INVALID_UI");
  }, 60000);
  it("keeps headless output a single clean JSON document with plain or auto", async () => {
    for (const ui of ["plain", "auto"]) {
      const result = await run([
        "new",
        "--ui",
        ui,
        "--dry-run",
        "--app",
        "cli",
        "--json",
      ]);
      expect(result.code).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).not.toContain("\u001b");
      expect(JSON.parse(result.stdout)).toMatchObject({
        dryRun: true,
        recommendation: { recipe: "cli-typescript" },
      });
    }
  }, 60000);
});

describe("terminal cell text", () => {
  it("counts wide characters as two cells and combining marks as none", () => {
    expect(cellWidth("abc")).toBe(3);
    expect(cellWidth("日本語")).toBe(6);
    expect(cellWidth("é")).toBe(1);
    expect(cellWidth("😀")).toBe(2);
    expect(cellWidth("a\u001bb")).toBe(2);
  });
  it("clips at grapheme boundaries within the cell budget", () => {
    for (const text of [
      "日本語のアプリ名前",
      "éééééé",
      "a😀b😀c😀d",
      "plain ascii text that is long",
    ])
      for (let max = 1; max <= 14; max++) {
        const clipped = clipCells(text, max);
        expect(cellWidth(clipped)).toBeLessThanOrEqual(max);
        // A combining mark never starts the output, so no grapheme is split.
        expect(clipped.codePointAt(0)).not.toBe(0x301);
      }
    expect(clipCells("short", 10)).toBe("short");
    expect(clipCells("日本語", 5)).toBe("日本…");
    expect(clipCells("anything", 0)).toBe("");
  });
  it("wraps by cells and never exceeds the width", () => {
    const lines = wrapCells(
      "日本語 のアプリ名前 is wrapped with some English words too and averyveryverylongwordthatcannotfit",
      20,
    );
    expect(lines.length).toBeGreaterThan(2);
    for (const line of lines) expect(cellWidth(line)).toBeLessThanOrEqual(20);
    expect(wrapCells("", 20)).toEqual([]);
  });
});
