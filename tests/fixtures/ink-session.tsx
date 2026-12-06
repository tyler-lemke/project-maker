import { PassThrough, Writable } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import { render } from "ink";
import { expect } from "vitest";
import type { IntentDraft } from "../../src/application/intent.js";
import type { WorkbenchAppProps } from "../../src/ui/app.js";
import { WorkbenchApp } from "../../src/ui/app.js";
import type { Outcome } from "../../src/ui/state.js";
import { draftOf } from "../application-fixture.js";

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** Sessions whose output activity `settle` watches. */
const live = new Set<{ lastWrite: number }>();
/**
 * Wait until the interface has gone quiet: no session has written output for a
 * short window. Event-driven rather than a fixed sleep, so it neither races a
 * slow machine nor wastes time on a fast one.
 */
export async function settle(): Promise<void> {
  const started = Date.now();
  await sleep(25);
  while (Date.now() - started < 5000) {
    const now = Date.now();
    if ([...live].every((s) => now - s.lastWrite >= 35)) return;
    await sleep(10);
  }
}
/** Terminal cells: wide East Asian/emoji characters take two, combining marks none. */
export const cells = (text: string): number =>
  [...text].reduce((sum, char) => {
    const c = char.codePointAt(0)!;
    if (c >= 0x300 && c <= 0x36f) return sum;
    const wide =
      (c >= 0x1100 && c <= 0x115f) ||
      (c >= 0x2e80 && c <= 0xa4cf) ||
      (c >= 0xac00 && c <= 0xd7a3) ||
      (c >= 0xf900 && c <= 0xfaff) ||
      (c >= 0xfe30 && c <= 0xfe6f) ||
      (c >= 0xff00 && c <= 0xff60) ||
      (c >= 0xffe0 && c <= 0xffe6) ||
      (c >= 0x1f300 && c <= 0x1faff);
    return sum + (wide ? 2 : 1);
  }, 0);

const sessions: { close(): void }[] = [];
export function closeSessions(): void {
  for (const s of sessions.splice(0)) s.close();
}
export function session(
  columns: number,
  rows: number,
  options: {
    draft?: IntentDraft;
    screenReader?: boolean;
    loadInput?: WorkbenchAppProps["loadInput"];
    readEvidence?: WorkbenchAppProps["readEvidence"];
    resolver?: WorkbenchAppProps["resolver"];
    savePlan?: WorkbenchAppProps["savePlan"];
    executor?: WorkbenchAppProps["executor"];
    writeSummary?: WorkbenchAppProps["writeSummary"];
    inspection?: WorkbenchAppProps["inspection"];
  } = {},
) {
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: () => stdin,
    ref: () => stdin,
    unref: () => stdin,
  });
  let frame = "";
  const activity = { lastWrite: Date.now() };
  live.add(activity);
  const stdout = Object.assign(
    new Writable({
      write(chunk, _e, done) {
        activity.lastWrite = Date.now();
        const text = stripVTControlCharacters(String(chunk));
        if (text.trim()) frame = text;
        done();
      },
    }),
    { columns, rows, isTTY: true },
  );
  const outcomes: Outcome[] = [];
  const instance = render(
    <WorkbenchApp
      draft={options.draft ?? draftOf()}
      onDone={(o) => outcomes.push(o)}
      screenReader={options.screenReader}
      loadInput={options.loadInput}
      readEvidence={options.readEvidence}
      resolver={options.resolver}
      savePlan={options.savePlan}
      executor={options.executor}
      writeSummary={options.writeSummary}
      inspection={options.inspection}
    />,
    {
      stdin: stdin as unknown as NodeJS.ReadStream,
      stdout: stdout as unknown as NodeJS.WriteStream,
      debug: true,
      patchConsole: false,
      exitOnCtrlC: false,
      ...(options.screenReader ? { isScreenReaderEnabled: true } : {}),
    },
  );
  const exited = instance.waitUntilExit();
  const api = {
    stdout,
    outcomes,
    exited,
    frame: () => frame,
    lines: () => frame.trimEnd().split("\n"),
    async press(...keys: string[]) {
      for (const key of keys) {
        stdin.write(key);
        // Wait until the interface has actually consumed the input...
        for (let i = 0; i < 500 && stdin.readableLength > 0; i++)
          await sleep(2);
        // ...then until the resulting render has gone quiet.
        await settle();
      }
    },
    async resize(next: { columns?: number; rows?: number }) {
      if (next.columns !== undefined) stdout.columns = next.columns;
      if (next.rows !== undefined) stdout.rows = next.rows;
      stdout.emit("resize");
      await settle();
    },
    close() {
      live.delete(activity);
      instance.unmount();
      instance.cleanup();
      stdin.destroy();
      stdout.destroy();
    },
  };
  sessions.push(api);
  return api;
}
export const KEY = {
  down: "\u001b[B",
  up: "\u001b[A",
  right: "\u001b[C",
  left: "\u001b[D",
  home: "\u001b[H",
  esc: "\u001b",
  ctrlC: "\u0003",
  ctrlU: "\u0015",
  tab: "\t",
  enter: "\r",
};
export const fits = (
  s: ReturnType<typeof session>,
  columns: number,
  rows: number,
) => {
  expect(s.lines().length).toBeLessThanOrEqual(rows);
  for (const line of s.lines())
    expect(cells(line)).toBeLessThanOrEqual(columns);
};

/**
 * The detail pane as flowing text, so wrapped sentences can be matched. In a
 * side-by-side layout it is the right-hand pane; when panes are stacked there
 * is no such column, so the whole frame is flattened instead.
 */
export function rightPane(frame: string): string {
  const lines = frame.split("\n");
  if (!lines.some((line) => line.includes("│ │")))
    return lines
      .map((line) =>
        line
          .replace(/[│╭╮╰╯─]/g, " ")
          .replace(/\s+/g, " ")
          .trim(),
      )
      .filter(Boolean)
      .join(" ");
  return lines
    .map((line) => {
      const at = line.indexOf("│ │");
      return at < 0
        ? ""
        : line
            .slice(at + 3)
            .replace(/│\s*$/, "")
            .trim();
    })
    .filter(Boolean)
    .join(" ");
}
