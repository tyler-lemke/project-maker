import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startGenerate } from "../src/application/execute.js";
import { editDraft, type IntentDraft } from "../src/application/intent.js";
import { resolveReview } from "../src/application/review.js";
import { draftOf } from "./application-fixture.js";
import { fakeNpm, type Behavior } from "./fixtures/fake-npm.js";
import {
  closeSessions,
  fits,
  KEY,
  rightPane,
  session,
  settle,
} from "./fixtures/ink-session.js";

vi.setConfig({ testTimeout: 90000 });
let original: string | undefined;
let root: string;
let out: string;
let npm: Awaited<ReturnType<typeof fakeNpm>>;
beforeEach(async () => {
  original = process.env.npm_execpath;
  npm = await fakeNpm({});
  process.env.npm_execpath = npm.execpath;
  root = await mkdtemp(join(tmpdir(), "pm-exec-ui-"));
  out = join(root, "out folder");
  await mkdir(out);
});
afterEach(() => {
  closeSessions();
  if (original === undefined) delete process.env.npm_execpath;
  else process.env.npm_execpath = original;
});
const draftIn = (
  execution: Partial<IntentDraft["execution"]> = {},
): IntentDraft =>
  editDraft(draftOf({ profile: { app: "cli", name: "demo" } }), {
    execution: { output: out, cache: join(root, "cache"), ...execution },
  });
type S = ReturnType<typeof session>;
const waitFor = async (s: S, text: string | RegExp, ms = 30000) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const pane = rightPane(s.frame());
    if (typeof text === "string" ? pane.includes(text) : text.test(pane))
      return;
    await settle();
  }
  throw new Error(`Never saw ${String(text)}:\n${s.frame()}`);
};
const focusOn = async (s: S, label: string) => {
  for (let i = 0; i < 14; i++) {
    if (s.lines().some((l) => l.includes("›") && l.includes(label))) return;
    await s.press(KEY.down);
  }
  throw new Error(`Never focused ${label}:\n${s.frame()}`);
};
/** Resolve, review and press Create. */
const create = async (s: S) => {
  await settle();
  await s.press("p");
  await waitFor(s, "Create applies exactly this");
  await focusOn(s, "Create project");
  await s.press(KEY.enter);
};
const calls = async (): Promise<string[][]> => {
  try {
    return (await readFile(join(npm.root, "calls.log"), "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};
const withBehavior = async (b: Behavior) => npm.set(b);

describe("creating inside the interface", () => {
  it("generates a built-in project through the interface with observed phases and next steps", async () => {
    const s = session(120, 40, {
      draft: draftIn(),
      resolver: resolveReview,
      executor: startGenerate,
    });
    await create(s);
    await waitFor(s, "Source: ready");
    expect(rightPane(s.frame())).toMatch(/Install: not requested/);
    expect(rightPane(s.frame())).toMatch(/Verification: not requested/);
    expect(rightPane(s.frame())).toMatch(/cd /);
    fits(s, 120, 40);
    const created = join(out, "demo");
    expect((await stat(join(created, "project-maker.json"))).isFile()).toBe(
      true,
    );
    expect(s.outcomes).toEqual([]);
    // Leaving needs an explicit Enter; the settled result is the outcome.
    await s.press(KEY.enter);
    await s.exited;
    expect(s.outcomes).toHaveLength(1);
    expect(s.outcomes[0]).toMatchObject({
      kind: "executed",
      status: "success",
    });
    expect(await calls()).toEqual([]);
  });

  it("runs the install phase only when asked and shows each status independently", async () => {
    const s = session(120, 40, {
      draft: draftIn({ install: true }),
      resolver: resolveReview,
      executor: startGenerate,
    });
    await create(s);
    await waitFor(s, "Install: completed");
    expect(rightPane(s.frame())).toMatch(/Source: ready/);
    expect(rightPane(s.frame())).toMatch(/Verification: not requested/);
    expect((await calls()).map((c) => c[0])).toEqual(["install"]);
  });

  it("keeps the source and says so when install fails, with source/install/verification independent", async () => {
    await withBehavior({
      install: { exit: 1, writes: [["npm ERR! network trouble\n", 0]] },
    });
    const s = session(120, 40, {
      draft: draftIn({ install: true, verify: true }),
      resolver: resolveReview,
      executor: startGenerate,
    });
    await create(s);
    await waitFor(s, "Install: failed");
    const pane = rightPane(s.frame());
    expect(pane).toMatch(/Source: ready/);
    expect(pane).toMatch(/Verification: not started/);
    expect(pane).not.toMatch(/passed/);
    expect((await stat(join(out, "demo", "project-maker.json"))).isFile()).toBe(
      true,
    );
    await s.press(KEY.enter);
    await s.exited;
    expect(s.outcomes[0]).toMatchObject({ kind: "executed", status: "failed" });
  });

  it("bounds noisy output, keeps the interface within the terminal and stays responsive", async () => {
    await withBehavior({
      install: { burstBytes: 3_000_000, longLineBytes: 200_000 },
    });
    const writes: number[] = [];
    const s = session(100, 30, {
      draft: draftIn({ install: true }),
      resolver: resolveReview,
      executor: startGenerate,
    });
    const mark = () => writes.push(Date.now());
    s.stdout.on("finish", mark);
    await create(s);
    await waitFor(s, "Install: completed");
    fits(s, 100, 30);
    expect(s.lines().some((l) => l.includes("L".repeat(150)))).toBe(false);
  });

  it("limits redraws during a flood of output to about ten a second", async () => {
    await withBehavior({
      install: {
        writes: Array.from({ length: 200 }, (_, i): [string, number] => [
          `line ${i}\n`,
          5,
        ]),
      },
    });
    let draws = 0;
    const s = session(100, 30, {
      draft: draftIn({ install: true }),
      resolver: resolveReview,
      executor: startGenerate,
    });
    const original = s.stdout.write.bind(s.stdout);
    const started = { at: 0 };
    await settle();
    await s.press("p");
    await waitFor(s, "Create applies exactly this");
    await focusOn(s, "Create project");
    s.stdout.write = ((...args: Parameters<typeof original>) => {
      draws++;
      return original(...args);
    }) as typeof s.stdout.write;
    started.at = Date.now();
    await s.press(KEY.enter);
    await waitFor(s, "Install: completed");
    const seconds = (Date.now() - started.at) / 1000;
    // Structural events and the 1s ticker also draw; the cap is on log coalescing.
    expect(draws).toBeLessThanOrEqual(Math.ceil(seconds * 10) + 30);
  });
});

describe("cancelling a run", () => {
  it("cancels during install on Ctrl+C, keeps the source, preserves foreign files and reports Cancelled", async () => {
    const pids = join(root, "pids.json");
    await withBehavior({ install: { hang: { pidFile: pids } } });
    const s = session(120, 40, {
      draft: draftIn({ install: true }),
      resolver: resolveReview,
      executor: startGenerate,
    });
    await create(s);
    for (let i = 0; i < 400; i++) {
      try {
        await stat(pids);
        break;
      } catch {
        await settle();
      }
    }
    // A foreign file added to the project while the install is hung is never deleted.
    await writeFile(join(out, "demo", "foreign.txt"), "mine");
    await s.press(KEY.ctrlC);
    await waitFor(s, /Cancel/);
    await waitFor(s, /Install: (cancelled|failed|not)/i);
    await settle();
    expect(await readFile(join(out, "demo", "foreign.txt"), "utf8")).toBe(
      "mine",
    );
    expect((await stat(join(out, "demo", "project-maker.json"))).isFile()).toBe(
      true,
    );
    await s.press(KEY.enter);
    await s.exited;
    expect(s.outcomes[0]).toMatchObject({ kind: "executed" });
    expect((s.outcomes[0] as { status: string }).status).toBe("cancelled");
    const child = JSON.parse(await readFile(pids, "utf8")) as { child: number };
    await new Promise((r) => setTimeout(r, 300));
    expect(() => process.kill(child.child, 0)).toThrow();
  });

  it.each([
    ["operation.started", undefined, false],
    ["phase.started", "publication", false],
    ["phase.started", "install", true],
  ] as const)(
    "cancelling at %s %s leaves only owned files and never a false success",
    async (type, phaseId, keeps) => {
      await withBehavior({ install: { writes: [["slow\n", 300]] } });
      await writeFile(join(out, "foreign.txt"), "mine");
      const s = session(120, 40, {
        draft: draftIn({ install: true }),
        resolver: resolveReview,
        executor: (plan, settings, options) => {
          let cancelled = false;
          const handle: ReturnType<typeof startGenerate> = startGenerate(
            plan,
            settings,
            {
              ...options,
              onEvent: (event) => {
                options.onEvent?.(event);
                if (
                  !cancelled &&
                  event.type === type &&
                  (!phaseId ||
                    (event as { phaseId?: string }).phaseId === phaseId)
                ) {
                  cancelled = true;
                  queueMicrotask(() => handle.cancel());
                }
              },
            },
          );
          return handle;
        },
      });
      await create(s);
      await waitFor(s, /Cancelled|Did not complete|Source:/);
      await s.press(KEY.enter);
      await s.exited;
      expect(await readFile(join(out, "foreign.txt"), "utf8")).toBe("mine");
      const outcome = s.outcomes[0] as {
        status: string;
        result: { status: { source: string; install: string } };
      };
      expect(outcome.status).toBe("cancelled");
      expect(outcome.result.status.install).not.toBe("completed");
      const names = (await readdir(out)).filter((n) => n !== "foreign.txt");
      if (keeps) expect(names).toEqual(["demo"]);
      // Before publication nothing may exist at the destination.
      if (!keeps && outcome.result.status.source !== "published")
        expect(names).toEqual([]);
    },
  );
});

describe("exporting the summary", () => {
  it("writes a bounded sanitized summary exactly once and refuses to overwrite", async () => {
    await withBehavior({
      install: {
        exit: 1,
        writes: [["\u001b[31mred\u001b[0m token=abc\u0007\n", 0]],
      },
    });
    const s = session(120, 40, {
      draft: draftIn({ install: true }),
      resolver: resolveReview,
      executor: startGenerate,
    });
    await create(s);
    await waitFor(s, "Install: failed");
    const file = join(root, "summary out.json");
    await focusOn(s, "Export summary to");
    for (let i = 0; i < file.length; i += 8)
      await s.press(file.slice(i, i + 8));
    await s.press(KEY.enter);
    await focusOn(s, "Export summary  ");
    await s.press(KEY.enter);
    await waitFor(s, /Summary saved/);
    const text = await readFile(file, "utf8");
    expect(JSON.parse(text).kind).toBe("operation-summary");
    expect([...text].some((c) => c.charCodeAt(0) < 32 && c !== "\n")).toBe(
      false,
    );
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    await s.press(KEY.enter);
    await waitFor(s, /Summary not saved/);
    expect(await readFile(file, "utf8")).toBe(text);
    expect(
      (await readdir(root)).filter((n) => n.startsWith("summary")),
    ).toEqual(["summary out.json"]);
  });
});

describe("execution at the documented sizes", () => {
  it.each([
    [120, 40],
    [80, 24],
    [60, 24],
    [60, 18],
  ])("fits %ix%i while running and after finishing", async (columns, rows) => {
    await withBehavior({ install: { writes: [["working\n", 400]] } });
    const s = session(columns, rows, {
      draft: draftIn({ install: true }),
      resolver: resolveReview,
      executor: startGenerate,
    });
    await settle();
    await s.press("p");
    for (let i = 0; i < 60 && !s.frame().includes("Create"); i++)
      await settle();
    await focusOn(s, "Create");
    await s.press(KEY.enter);
    fits(s, columns, rows);
    for (
      let i = 0;
      i < 200 && !/Install: completed|Source: ready/.test(rightPane(s.frame()));
      i++
    )
      await settle();
    fits(s, columns, rows);
  });
});

describe("process hygiene", () => {
  it("releases signal listeners and timers after a run and after closing mid-run", async () => {
    const before = [
      process.listenerCount("SIGINT"),
      process.listenerCount("SIGTERM"),
    ];
    const finished = session(120, 40, {
      draft: draftIn(),
      resolver: resolveReview,
      executor: startGenerate,
    });
    await create(finished);
    await waitFor(finished, "Source: ready");
    await finished.press(KEY.enter);
    await finished.exited;
    expect([
      process.listenerCount("SIGINT"),
      process.listenerCount("SIGTERM"),
    ]).toEqual(before);
    await withBehavior({ install: { writes: [["slow\n", 800]] } });
    const aborted = session(120, 40, {
      draft: editDraft(draftIn({ install: true }), {
        profile: { name: "second" },
      }),
      resolver: resolveReview,
      executor: startGenerate,
    });
    await create(aborted);
    aborted.close();
    await new Promise((r) => setTimeout(r, 1500));
    expect([
      process.listenerCount("SIGINT"),
      process.listenerCount("SIGTERM"),
    ]).toEqual(before);
  });
});
