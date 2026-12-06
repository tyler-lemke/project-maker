import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Failure, type Context } from "./lib/context.js";
import {
  focusOn,
  pressCreate,
  prose,
  toReview,
  typeText,
} from "./lib/flows.js";

export interface Scenario {
  id: string;
  title: string;
  /** A reason this scenario cannot run here; it is then reported unavailable. */
  requires?: (ctx: Context) => Promise<string | undefined>;
  run: (ctx: Context) => Promise<void>;
}
const SIZES: [number, number][] = [
  [120, 40],
  [80, 24],
  [60, 24],
];

/** An owned home, output and cache for one session. */
async function area(ctx: Context, label: string) {
  const home = await ctx.tmp(label);
  const out = await ctx.dir(home, "out");
  const cache = await ctx.dir(home, "cache");
  return { home, out, cache, npmCache: join(home, "npm") };
}
const newArgs = (a: { out: string; cache: string }, ...extra: string[]) => [
  "new",
  "demo",
  "--app",
  "cli",
  "--output",
  a.out,
  "--cache",
  a.cache,
  ...extra,
];

export const coreScenarios: Scenario[] = [
  {
    id: "shape-default-sizes",
    title:
      "Default Shape renders, fits and cancels cleanly at 120x40, 80x24 and 60x24",
    async run(ctx) {
      for (const [columns, rows] of SIZES) {
        const a = await area(ctx, `shape-${columns}`);
        const s = await ctx.start(newArgs(a), { columns, rows, home: a.home });
        await s.waitForText("PROJECT MAKER");
        await s.settle();
        ctx.expect(
          s.fits(),
          `Shape does not fit ${columns}x${rows}:\n${s.text()}`,
        );
        ctx.expect(
          /q (cancel|quit)/.test(s.text()),
          "The cancel hint is not visible.",
        );
        await s.type("q");
        const exit = await s.waitExit();
        ctx.expect(
          exit.code === 130,
          `Expected exit 130, got ${JSON.stringify(exit)}.`,
        );
        await ctx.expectRestored(s);
        ctx.expect(
          (await readdir(a.out)).length === 0,
          "Cancelling created files.",
        );
        ctx.observe(
          `${columns}x${rows}: fits, cancel exit 130, nothing created`,
        );
      }
    },
  },
  {
    id: "shape-exact-edit-with-q",
    title:
      "Exact name and slider edits accept the letter q and digits; q elsewhere cancels",
    async run(ctx) {
      const a = await area(ctx, "edit");
      const s = await ctx.start(newArgs(a), { home: a.home });
      await s.waitForText("YOUR PROJECT");
      await s.press("up"); // Project name
      await s.type("qapp");
      await s.waitFor("the typed name in the editor", (x) =>
        x.text().includes("demoqapp"),
      );
      ctx.expect(
        s.exit === undefined,
        "q inside the name field quit the program.",
      );
      await s.press("esc");
      await s.waitFor(
        "the committed name restored",
        (x) => !x.text().includes("demoqapp"),
      );
      await s.press("down", "down"); // Persisted data
      await s.type("250");
      await s.press("enter");
      await s.waitForText("250 GB");
      ctx.observe(
        "typing q in the name did not quit; Esc restored; 250 GB committed exactly",
      );
      await s.type("q");
      ctx.expect(
        (await s.waitExit()).code === 130,
        "q on a slider did not cancel.",
      );
      await ctx.expectRestored(s);
    },
  },
  {
    id: "advanced-features-policy-floor",
    title: "Advanced requirements, a feature toggle and a policy quality floor",
    async run(ctx) {
      const a = await area(ctx, "adv");
      const policy = join(a.home, "policy.json");
      await writeFile(
        policy,
        JSON.stringify({ schemaVersion: 1, id: "floor", minimumQuality: 90 }),
      );
      const s = await ctx.start(
        [
          "new",
          "demo",
          "--app",
          "web",
          "--output",
          a.out,
          "--cache",
          a.cache,
          "--policy",
          policy,
        ],
        { home: a.home },
      );
      await s.waitForText("YOUR PROJECT");
      await s.type("]");
      await s.waitForText("REQUIREMENTS & FEATURES");
      await s.waitFor("the policy floor", (x) =>
        /Quality 65 → 90 by policy; your request is kept/.test(prose(x)),
      );
      ctx.expect(
        !/Reset requirements\s+undefined/.test(s.text()),
        "A requirement action shows the text 'undefined'.",
      );
      // Select the first feature this application can take.
      let toggled = false;
      for (let i = 0; i < 14 && !toggled; i++) {
        await s.press("down");
        const row = s.lines().find((l) => l.includes("›"));
        if (row?.includes("Feature:") && row.includes("[ ] off")) {
          await s.type(" ");
          await s.waitForText("[x] selected");
          toggled = true;
        }
      }
      ctx.expect(toggled, "No feature could be selected.");
      ctx.observe(
        "policy floor shown beside the unchanged request (65 → 90); a feature selected",
      );
      ctx.expect(s.fits(), "Advanced does not fit.");
      await s.type("q");
      await s.waitExit();
      await ctx.expectRestored(s);
    },
  },
  {
    id: "compare-recipe-detail-sizes",
    title: "Compare/select/Back and recipe evidence at 120x40, 80x24 and 60x24",
    async run(ctx) {
      for (const [columns, rows] of SIZES) {
        const a = await area(ctx, `cmp-${columns}`);
        const s = await ctx.start(newArgs(a), { columns, rows, home: a.home });
        await s.waitForText("PROJECT MAKER");
        for (let i = 0; i < 3; i++) await s.type("]");
        await s.waitForText("COMPARE CHOICES");
        ctx.expect(s.fits(), `Compare does not fit ${columns}x${rows}.`);
        await s.press("down");
        await s.press("enter");
        await s.settle();
        await s.press("esc");
        await s.waitFor(
          "a previous screen after Back",
          (x) => !x.text().includes("COMPARE CHOICES"),
        );
        for (let i = 0; i < 7 && !s.text().includes("RECIPES & EVIDENCE"); i++)
          await s.type("]");
        await s.waitForText("RECIPES & EVIDENCE");
        await focusOn(s, "Read local evidence");
        await s.press("enter");
        await s.waitFor(
          "an evidence status",
          (x) =>
            /Execution evidence:/.test(prose(x)) ||
            /none|unreadable|applicable/i.test(x.text()),
        );
        ctx.expect(s.fits(), `Recipe does not fit ${columns}x${rows}.`);
        await s.type("q");
        await s.waitExit();
        await ctx.expectRestored(s);
        ctx.observe(
          `${columns}x${rows}: compare select/back and recipe evidence fit`,
        );
      }
    },
  },
  {
    id: "resize-while-editing",
    title:
      "Resizing rows only, columns only and below the minimum keeps an open edit",
    async run(ctx) {
      const a = await area(ctx, "resize");
      const s = await ctx.start(newArgs(a), {
        columns: 100,
        rows: 30,
        home: a.home,
      });
      await s.waitForText("YOUR PROJECT");
      await s.press("up");
      await s.type("ab");
      await s.waitFor("the open edit", (x) => x.text().includes("demoab"));
      await s.resize(100, 20);
      await s.waitFor(
        "a fitting frame after fewer rows",
        (x) => x.fits() && x.text().includes("demoab"),
      );
      await s.resize(70, 20);
      await s.waitFor(
        "a fitting frame after fewer columns",
        (x) => x.fits() && x.text().includes("demoab"),
      );
      await s.resize(50, 14);
      await s.waitFor("size guidance", (x) =>
        /Terminal too small/.test(x.text()),
      );
      ctx.expect(s.fits(), "The size guidance does not fit.");
      await s.resize(100, 30);
      await s.waitFor("the edit after growing back", (x) =>
        x.text().includes("demoab"),
      );
      ctx.observe(
        "rows-only, columns-only and below-minimum resizes kept the open edit",
      );
      await s.press("esc");
      // q is text inside the name field, so leave it before cancelling.
      await s.press("down");
      await s.type("q");
      await s.waitExit();
      await ctx.expectRestored(s);
    },
  },
  {
    id: "repeated-enter-one-operation",
    title:
      "Repeated Enter cannot skip the resolved review or start two operations",
    async run(ctx) {
      const a = await area(ctx, "enter");
      const fake = await ctx.fake({});
      const s = await ctx.start(newArgs(a), {
        home: a.home,
        env: { npm_execpath: fake.execpath },
      });
      await s.waitForText("YOUR PROJECT");
      // A burst right after opening review: Enters while resolving are consumed.
      await s.type("p", "press p (review)");
      await s.mash("enter", 2000);
      await s.settle(150, 6000);
      ctx.expect(
        (await readdir(a.out)).length === 0,
        "A burst of Enter created a project.",
      );
      await s.waitFor("a stable screen", (x) =>
        /YOUR PROJECT|FROZEN PLAN/.test(x.text()),
      );
      if (!/FROZEN PLAN/.test(s.text())) await toReview(s);
      await focusOn(s, "Create project");
      await s.burst("enter", 10);
      await s.waitFor(
        "one finished operation",
        (x) => /Source: ready/.test(prose(x)),
        40_000,
      );
      const runs = await readdir(join(a.cache, "runs")).catch(() => []);
      ctx.expect(
        runs.length === 1,
        `Expected one operation, found ${runs.length}.`,
      );
      ctx.expect(
        (await readdir(a.out)).join() === "demo",
        "Expected exactly one project.",
      );
      ctx.observe(
        "two seconds of held Enter never skipped review; ten Enters on Create started exactly one operation",
      );
      await s.press("enter");
      ctx.expect(
        (await s.waitExit()).code === 0,
        "The finished run did not exit 0.",
      );
      await ctx.expectRestored(s);
    },
  },
  {
    id: "source-only-generation",
    title: "Built-in source-only generation through the interface runs no npm",
    async run(ctx) {
      const a = await area(ctx, "source");
      const fake = await ctx.fake({});
      const s = await ctx.start(newArgs(a), {
        home: a.home,
        env: { npm_execpath: fake.execpath },
      });
      await s.waitForText("YOUR PROJECT");
      await toReview(s);
      await pressCreate(s);
      await s.waitFor(
        "source ready",
        (x) => /Source: ready/.test(prose(x)),
        40_000,
      );
      ctx.expect(
        /Install: not requested/.test(prose(s)),
        "Install was not reported as not requested.",
      );
      await s.press("enter");
      ctx.expect((await s.waitExit()).code === 0, "Exit was not 0.");
      const project = join(a.out, "demo");
      ctx.expect((await fake.calls()).length === 0, "npm was invoked.");
      for (const name of [
        "node_modules",
        "package-lock.json",
        "project-maker.state.json",
      ])
        await stat(join(project, name)).then(
          () => {
            throw new Failure(`${name} exists after a source-only run.`);
          },
          () => undefined,
        );
      await stat(join(project, "project-maker.json"));
      ctx.observe(
        "no npm call, no node_modules, no lock, no managed state; manifest present",
      );
      await ctx.expectRestored(s);
    },
  },
  {
    id: "handled-error-cleanup",
    title:
      "A handled error (existing destination) leaves the terminal restored",
    async run(ctx) {
      const a = await area(ctx, "error");
      await mkdir(join(a.out, "demo"));
      await writeFile(join(a.out, "demo", "keep.txt"), "mine");
      const s = await ctx.start(newArgs(a), { home: a.home });
      await s.waitForText("YOUR PROJECT");
      await s.type("p");
      await s.waitFor("the handled error", (x) =>
        /TARGET_EXISTS|already exists/i.test(prose(x)),
      );
      ctx.expect(s.fits(), "The error screen does not fit.");
      await s.type("q");
      ctx.expect(
        (await s.waitExit()).code === 130,
        "q did not cancel after the error.",
      );
      await ctx.expectRestored(s);
      ctx.expect(
        (await readdir(join(a.out, "demo"))).join() === "keep.txt",
        "The existing destination was changed.",
      );
      ctx.observe(
        "TARGET_EXISTS shown; the existing folder is untouched; terminal restored",
      );
    },
  },
];
export { typeText };
