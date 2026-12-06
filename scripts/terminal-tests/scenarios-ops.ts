import { execFile } from "node:child_process";
import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  captureArtifact,
  publishArtifact,
  storeArtifact,
} from "../../src/setup/artifacts.js";
import { textSources } from "../../src/setup/compose.js";
import { fixturePlan } from "../../tests/setup-fixture.js";
import { Failure, type Context } from "./lib/context.js";
import {
  focusOn,
  pressCreate,
  prose,
  toReview,
  typeText,
} from "./lib/flows.js";
import type { Scenario } from "./scenarios-core.js";

const run = promisify(execFile);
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
const json = (text: string): Record<string, unknown> =>
  JSON.parse(text) as Record<string, unknown>;
/** The registry answers right now (installs need it; offline hosts report unavailable). */
async function registryReachable(): Promise<string | undefined> {
  try {
    await run("npm", ["view", "semver@7.8.5", "version", "--prefer-online"], {
      timeout: 30_000,
    });
    return undefined;
  } catch {
    return "The npm registry was not reachable from this host, so a real install cannot be observed.";
  }
}
async function readPids(
  path: string,
): Promise<{ child: number; parent: number }> {
  return JSON.parse(await readFile(path, "utf8")) as {
    child: number;
    parent: number;
  };
}
/** Start an interactive create with a hanging install and wait until npm is running. */
async function hangingInstall(
  ctx: Context,
  label: string,
  extraArgs: string[] = [],
) {
  const a = await area(ctx, label);
  const pidFile = join(a.home, "pids.json");
  const fake = await ctx.fake({ install: { hang: { pidFile } } });
  const s = await ctx.start(newArgs(a, "--install", ...extraArgs), {
    home: a.home,
    env: { npm_execpath: fake.execpath },
  });
  await s.waitForText("YOUR PROJECT");
  await toReview(s);
  await pressCreate(s);
  await ctx.until("the owned child to start", async () =>
    (await readFile(pidFile, "utf8").catch(() => "")).includes("parent"),
  );
  const pids = await readPids(pidFile);
  await s.waitFor("the running screen", (x) =>
    /Running|RUNNING/.test(x.text()),
  );
  return { a, s, fake, pids, pidFile };
}

export const opsScenarios: Scenario[] = [
  {
    id: "cancel-signals-descendants",
    title:
      "Ctrl+C, SIGTERM and repeated Ctrl+C stop owned child work and its descendants",
    async run(ctx) {
      for (const how of ["ctrl-c", "sigterm", "repeated-ctrl-c"] as const) {
        const { a, s, pids } = await hangingInstall(ctx, `cancel-${how}`);
        ctx.expect(
          ctx.alive(pids.parent) && ctx.alive(pids.child),
          "The owned children were not running.",
        );
        if (how === "ctrl-c") {
          for (const [columns, rows] of [
            [80, 24],
            [60, 18],
            [120, 40],
          ] as const) {
            await s.resize(columns, rows);
            await s.waitFor(
              `a fitting frame at ${columns}x${rows}`,
              (x) => x.fits() && /Running/.test(x.text()),
            );
          }
          ctx.observe(
            "resized to 80x24, 60x18 and back while an install ran; the frame fit each time",
          );
        }
        if (how === "sigterm") s.signal("SIGTERM");
        else if (how === "ctrl-c") await s.type("\u0003", "Ctrl+C");
        else {
          await s.type("\u0003", "Ctrl+C");
          await s.type("\u0003", "Ctrl+C");
          await s.type("\u0003", "Ctrl+C");
        }
        await s.waitFor(
          "the settled result",
          (x) => /Did not complete|Cancelled|Source: ready/.test(prose(x)),
          30_000,
        );
        const leftover = await ctx.untilGone([pids.parent, pids.child]);
        ctx.expect(
          leftover.length === 0,
          `Descendants survived ${how}: ${leftover.join(", ")}`,
        );
        ctx.expect(
          /Source: ready/.test(prose(s)) &&
            /Install: (failed|not started)/.test(prose(s)),
          "The result did not keep the source and show the install honestly.",
        );
        await s.press("enter");
        const exit = await s.waitExit();
        ctx.expect(
          exit.code === 130,
          `Expected exit 130 after ${how}, got ${JSON.stringify(exit)}.`,
        );
        await ctx.expectRestored(s);
        ctx.expect(
          (await readdir(a.out)).join() === "demo",
          "The published source was not preserved.",
        );
        ctx.observe(
          `${how}: children ${pids.parent}/${pids.child} gone, source kept, exit 130, terminal restored`,
        );
      }
    },
  },
  {
    id: "noisy-output-bounds",
    title:
      "Noisy output with split UTF-8 and control sequences stays bounded and sanitized",
    async run(ctx) {
      const a = await area(ctx, "noisy");
      const fake = await ctx.fake({
        install: {
          writes: [
            ["\u001b[31mred\u001b[0m \u001b]0;hostile-title\u0007visible\n", 0],
            ["caf\xc3", 30],
            ["\xa9 and \xe2\x82", 30],
            ["\xac split\n", 0],
          ],
          burstBytes: 10_000_000,
          longLineBytes: 200_000,
        },
      });
      const s = await ctx.start(newArgs(a, "--install"), {
        home: a.home,
        env: { npm_execpath: fake.execpath },
      });
      await s.waitForText("YOUR PROJECT");
      await toReview(s);
      await pressCreate(s);
      let sawBound = false;
      let tooWide = false;
      await s.waitFor(
        "the install to finish",
        (x) => {
          if (!x.fits()) tooWide = true;
          if (/older lines left the bounded view|↑ \d+ older/.test(x.text()))
            sawBound = true;
          return /Install: completed/.test(prose(x));
        },
        120_000,
      );
      ctx.expect(
        !tooWide,
        "A frame exceeded the terminal while output streamed.",
      );
      ctx.expect(
        sawBound,
        "The bounded log never showed its visible truncation notice.",
      );
      const runs = join(a.cache, "runs");
      const id = (await readdir(runs))[0]!;
      const log = await readFile(join(runs, id, "operation.log"), "utf8");
      const logStat = await stat(join(runs, id, "operation.log"));
      ctx.expect(
        logStat.size <= 8 * 1024 * 1024 + 4096,
        `operation.log is ${logStat.size} bytes.`,
      );
      ctx.expect(
        log.includes("café") && log.includes("€ split"),
        "Split UTF-8 was not reassembled in the log.",
      );
      ctx.expect(
        !log.includes("\u001b") && !log.includes("hostile-title"),
        "Control sequences reached the log.",
      );
      const events = await stat(join(runs, id, "events.ndjson"));
      ctx.expect(
        events.size < 4 * 1024 * 1024,
        "The semantic journal is unexpectedly large.",
      );
      const result = json(
        await readFile(join(runs, id, "result.json"), "utf8"),
      ) as { warnings: string[] };
      ctx.expect(
        result.warnings.some((w) => /truncated|not persisted|overlong/.test(w)),
        "No bound was recorded.",
      );
      ctx.observe(
        `log ${logStat.size} bytes (≤ 8 MiB), warnings: ${result.warnings.join(" | ")}`,
      );
      await s.press("enter");
      ctx.expect((await s.waitExit()).code === 0, "The run did not exit 0.");
      await ctx.expectRestored(s);
    },
  },
  {
    id: "secret-redaction-in-output",
    title:
      "A supplied verification secret never reaches the screen, log, events or result",
    async run(ctx) {
      const a = await area(ctx, "secret");
      const secret = "SUPERSECRET-hunter2-value";
      const envFile = join(a.home, "verify.env");
      await writeFile(envFile, `DATABASE_URL=${secret}\n`);
      const fake = await ctx.fake({
        install: {
          writes: [
            [`connecting with ${secret.slice(0, 11)}`, 20],
            [`${secret.slice(11)} done\n`, 0],
            [`token=${secret}\n`, 0],
          ],
        },
      });
      const s = await ctx.start(
        newArgs(a, "--verify", "--database-env", envFile),
        { home: a.home, env: { npm_execpath: fake.execpath } },
      );
      await s.waitForText("YOUR PROJECT");
      let leaked = false;
      await toReview(s);
      await pressCreate(s);
      await s.waitFor(
        "the run to settle",
        (x) => {
          if (x.text().includes(secret) || x.rawTail().includes(secret))
            leaked = true;
          return /Did not complete|Finished|Verification:/.test(prose(x));
        },
        60_000,
      );
      ctx.expect(!leaked, "The secret appeared on the terminal.");
      const runs = join(a.cache, "runs");
      const id = (await readdir(runs))[0]!;
      for (const name of await readdir(join(runs, id)))
        ctx.expect(
          !(await readFile(join(runs, id, name), "utf8")).includes(secret),
          `The secret was written to ${name}.`,
        );
      ctx.observe(
        "a secret split across output chunks was redacted on screen and in every record of the run",
      );
      await s.press("enter");
      await s.waitExit();
      await ctx.expectRestored(s);
    },
  },
  {
    id: "sigkill-reconciliation",
    title:
      "SIGKILL during an install leaves a conservative record: inspect, refuse, release with proof, retry",
    async run(ctx) {
      const { a, s, pids, fake } = await hangingInstall(ctx, "kill");
      s.signal("SIGKILL");
      await s.waitExit(10_000);
      process.kill(pids.child, "SIGKILL");
      try {
        process.kill(pids.parent, "SIGKILL");
      } catch {
        /* already gone */
      }
      await ctx.untilGone([pids.parent, pids.child]);
      const list = json(
        (
          await ctx.cliPipe(
            ["runs", "list", "--cache", a.cache, "--json"],
            a.home,
          )
        ).stdout,
      ) as { runs: { runId: string; state: string }[] };
      ctx.expect(
        list.runs.length === 1 && list.runs[0]!.state === "incomplete",
        `Expected one incomplete run, got ${JSON.stringify(list.runs)}`,
      );
      const id = list.runs[0]!.runId;
      const shown = json(
        (
          await ctx.cliPipe(
            ["runs", "show", id, "--cache", a.cache, "--json"],
            a.home,
          )
        ).stdout,
      ) as {
        lock: { state: string; releasable: boolean };
        retry: { eligible: boolean; blockers: { code: string }[] };
      };
      ctx.expect(
        shown.lock.state === "present" && shown.lock.releasable,
        "The abandoned lock was not reported as releasable.",
      );
      ctx.expect(
        shown.retry.blockers.some((b) => b.code === "OPERATION_LOCKED"),
        "The lock did not block a retry.",
      );
      const refused = await ctx.cliPipe(
        ["runs", "retry", id, "--install", "--cache", a.cache, "--json"],
        a.home,
        { npm_execpath: fake.execpath },
      );
      ctx.expect(
        refused.code !== 0 && /RETRY_BLOCKED/.test(refused.stderr),
        "A retry was not refused while the lock stood.",
      );
      const noYes = await ctx.cliPipe(
        [
          "runs",
          "release-lock",
          id,
          "--project",
          join(a.out, "demo"),
          "--cache",
          a.cache,
          "--json",
        ],
        a.home,
      );
      ctx.expect(noYes.code === 2, "release-lock did not require --yes.");
      const released = await ctx.cliPipe(
        [
          "runs",
          "release-lock",
          id,
          "--project",
          join(a.out, "demo"),
          "--yes",
          "--cache",
          a.cache,
          "--json",
        ],
        a.home,
      );
      ctx.expect(
        released.code === 0,
        `release-lock failed: ${released.stderr}`,
      );
      await fake.set({});
      const retried = await ctx.cliPipe(
        ["runs", "retry", id, "--install", "--cache", a.cache, "--json"],
        a.home,
        { npm_execpath: fake.execpath },
      );
      ctx.expect(
        retried.code === 0,
        `The retry after release failed: ${retried.stderr}`,
      );
      ctx.observe(
        "incomplete run reported; lock blocked retry; release needed --yes and owner proof; retry then succeeded under a new run",
      );
    },
  },
  {
    id: "history-edit-and-retry",
    title:
      "Run history shows retry eligibility; an edited source refuses retry; restoring it allows a valid retry",
    async run(ctx) {
      const a = await area(ctx, "history");
      const fake = await ctx.fake({});
      const made = await ctx.cliPipe(
        [
          "new",
          "demo",
          "--app",
          "cli",
          "--yes",
          "--output",
          a.out,
          "--cache",
          a.cache,
          "--json",
        ],
        a.home,
        { npm_execpath: fake.execpath },
      );
      ctx.expect(made.code === 0, `Headless creation failed: ${made.stderr}`);
      const runId = (json(made.stdout) as { runId: string }).runId;
      const s = await ctx.start(
        ["new", "other", "--app", "cli", "--output", a.out, "--cache", a.cache],
        { home: a.home, env: { npm_execpath: fake.execpath } },
      );
      await s.waitForText("YOUR PROJECT");
      for (let i = 0; i < 5; i++) await s.type("]");
      await s.waitForText("DIAGNOSE & CACHE");
      await focusOn(s, "Read operation history");
      await s.press("enter");
      await s.waitFor("the run list", (x) => /1 operations/.test(prose(x)));
      await focusOn(s, runId.slice(0, 8));
      await s.press("enter");
      await s.waitFor("retry eligibility", (x) =>
        /Retry is allowed/.test(prose(x)),
      );
      ctx.observe("history shows the source-only run as retryable");
      const pkg = join(a.out, "demo", "package.json");
      const original = await readFile(pkg);
      await writeFile(pkg, '{"name":"edited"}\n');
      await s.press("enter");
      await s.waitFor("a blocked retry", (x) =>
        /Not retryable: SOURCE_CHANGED/.test(prose(x)),
      );
      const refused = await ctx.cliPipe(
        ["runs", "retry", runId, "--install", "--cache", a.cache, "--json"],
        a.home,
        { npm_execpath: fake.execpath },
      );
      ctx.expect(
        refused.code !== 0 && /RETRY_BLOCKED/.test(refused.stderr),
        "An edited source did not refuse a retry.",
      );
      ctx.expect(
        (await fake.calls()).length === 0,
        "npm ran for a refused retry.",
      );
      await writeFile(pkg, original);
      await s.press("enter");
      await s.waitFor("an allowed retry again", (x) =>
        /Retry is allowed/.test(prose(x)),
      );
      await s.type("q");
      await s.waitExit();
      await ctx.expectRestored(s);
      const ok = await ctx.cliPipe(
        ["runs", "retry", runId, "--install", "--cache", a.cache, "--json"],
        a.home,
        { npm_execpath: fake.execpath },
      );
      ctx.expect(ok.code === 0, `The valid retry failed: ${ok.stderr}`);
      ctx.expect(
        (await fake.calls()).map((c) => c[0]).join() === "install",
        "Only install should have run.",
      );
      ctx.observe(
        "edit refused (SOURCE_CHANGED); after restoring the bytes the retry ran only install",
      );
    },
  },
  {
    id: "inspect-diagnose-collisions-upgrade-refusal",
    title:
      "Diagnose repairs nothing, export/replay refuse collisions, and a conflicted upgrade cannot be applied",
    async run(ctx) {
      const a = await area(ctx, "inspect");
      const fake = await ctx.fake({});
      const made = await ctx.cliPipe(
        [
          "new",
          "demo",
          "--app",
          "cli",
          "--yes",
          "--output",
          a.out,
          "--cache",
          a.cache,
          "--json",
        ],
        a.home,
        { npm_execpath: fake.execpath },
      );
      ctx.expect(made.code === 0, `Headless creation failed: ${made.stderr}`);
      const artifact = json(made.stdout) as {
        artifact?: string;
        artifactId?: string;
      };
      const id = (artifact.artifact ?? artifact.artifactId ?? "") as string;
      ctx.expect(/^[a-f0-9]{64}$/.test(id), "No artifact id was reported.");
      // An upgrade fixture with a real conflict, in the same cache.
      const plan = await fixturePlan();
      const base = textSources({ "unchanged.ts": "old", "custom.ts": "base" });
      const baseArtifact = captureArtifact(plan, base);
      await storeArtifact(baseArtifact, base, a.cache);
      const upgradeRoot = await ctx.dir(a.home, "upgrade root");
      const project = await publishArtifact(baseArtifact, base, {
        output: upgradeRoot,
      });
      const next = textSources({
        "unchanged.ts": "new",
        "custom.ts": "upstream",
      });
      const target = captureArtifact(plan, next);
      await storeArtifact(target, next, a.cache);
      await writeFile(join(project, "custom.ts"), "my edit");

      const other = await ctx.dir(a.home, "other");
      const s = await ctx.start(
        ["new", "other", "--app", "cli", "--output", other, "--cache", a.cache],
        { home: a.home, env: { npm_execpath: fake.execpath } },
      );
      await s.waitForText("YOUR PROJECT");
      for (let i = 0; i < 5; i++) await s.type("]");
      await s.waitForText("DIAGNOSE & CACHE");
      await s.press("enter");
      await s.waitFor("the diagnostic", (x) =>
        /Native execution: not performed/.test(prose(x)),
      );
      ctx.expect(
        (await readdir(other)).length === 0 &&
          (await fake.calls()).length === 0,
        "Diagnose changed something or ran npm.",
      );
      ctx.observe(
        "diagnose reported tools and native execution not performed; no file or npm change",
      );

      await focusOn(s, "Read cache inventory");
      await s.press("enter");
      await s.waitFor("the inventory", (x) => /3 artifacts/.test(prose(x)));
      await focusOn(s, id.slice(0, 12));
      await s.press("enter");
      await s.waitFor("the artifact", (x) => /Package/.test(prose(x)));
      await focusOn(s, "Export to");
      await typeText(s, join(a.out, "demo"));
      await s.press("enter");
      await focusOn(s, "Review export");
      await s.press("enter");
      await s.waitFor("an export collision", (x) =>
        /DESTINATION_EXISTS/.test(prose(x)),
      );
      await s.press("enter"); // Back
      await focusOn(s, "Replay into folder");
      await typeText(s, a.out);
      await s.press("enter");
      await focusOn(s, "Review replay");
      await s.press("enter");
      await s.waitFor("a replay collision", (x) =>
        /DESTINATION_EXISTS/.test(prose(x)),
      );
      await s.press("enter"); // Back
      ctx.expect(
        (await readdir(join(a.out, "demo"))).includes("project-maker.json"),
        "The existing project was changed.",
      );
      ctx.observe(
        "export and replay each refused an existing destination in review; nothing was written",
      );

      // Upgrade: the conflicted review cannot be applied.
      await focusOn(s, "Read cache inventory");
      await s.press("enter");
      await s.waitFor("the inventory", (x) => /3 artifacts/.test(prose(x)));
      await focusOn(s, target.id.slice(0, 12));
      await s.press("enter");
      await s.waitFor("the target artifact", (x) => /Package/.test(prose(x)));
      await focusOn(s, "Upgrade project at");
      await typeText(s, project);
      await s.press("enter");
      await focusOn(s, "Review upgrade to this artifact");
      await s.press("enter");
      await s.waitFor(
        "the upgrade review",
        (x) =>
          /1 conflict/.test(prose(x)) && /Apply is unavailable/.test(prose(x)),
      );
      ctx.expect(
        /Apply this review\s+unavailable/.test(s.text()),
        "Apply is not shown as unavailable.",
      );
      for (let i = 0; i < 6; i++) await s.press("down");
      await s.press("enter");
      ctx.expect(
        !/Source updated/.test(prose(s)),
        "A conflicted upgrade was applied.",
      );
      ctx.expect(
        (await readFile(join(project, "unchanged.ts"), "utf8")) === "old",
        "The project changed.",
      );
      await stat(join(project, ".project-maker")).then(
        () => {
          throw new Failure("The review created a lock or backup directory.");
        },
        () => undefined,
      );
      ctx.observe(
        "the conflicted upgrade review showed Apply unavailable; the project is untouched",
      );
      await s.press("esc");
      await s.press("esc");
      await s.type("q");
      await s.waitExit();
      await ctx.expectRestored(s);
    },
  },
  {
    id: "non-tty-json-discipline",
    title:
      "Without a terminal, JSON commands print one clean document and Ink mode conflicts are refused",
    async run(ctx) {
      const a = await area(ctx, "json");
      const fake = await ctx.fake({});
      const env = { npm_execpath: fake.execpath };
      const created = await ctx.cliPipe(
        [
          "new",
          "demo",
          "--app",
          "cli",
          "--yes",
          "--output",
          a.out,
          "--cache",
          a.cache,
          "--json",
        ],
        a.home,
        env,
      );
      const cases: [string, string[], number][] = [
        ["recommend", ["recommend", "--preset", "startup", "--json"], 0],
        ["doctor", ["doctor", "--output", a.out, "--json"], 0],
        ["cache list", ["cache", "list", "--cache", a.cache, "--json"], 0],
        ["runs list", ["runs", "list", "--cache", a.cache, "--json"], 0],
      ];
      ctx.expect(
        created.code === 0,
        `new --yes --json failed: ${created.stderr}`,
      );
      for (const [name, argv, code] of cases) {
        const result = await ctx.cliPipe(argv, a.home, env);
        ctx.expect(
          result.code === code,
          `${name} exited ${result.code}: ${result.stderr}`,
        );
        ctx.expect(
          !result.stdout.includes("\u001b") && result.stderr === "",
          `${name} wrote terminal control text or stderr.`,
        );
        JSON.parse(result.stdout);
        ctx.observe(`${name}: one JSON document, no ANSI, empty stderr`);
      }
      JSON.parse(created.stdout);
      const conflict = await ctx.cliPipe(
        ["new", "x", "--ui", "ink", "--json"],
        a.home,
      );
      ctx.expect(
        conflict.code === 2 && /UI_MODE_CONFLICT/.test(conflict.stderr),
        "--ui ink with --json was not refused.",
      );
      ctx.observe("new --ui ink --json refused with UI_MODE_CONFLICT (exit 2)");
    },
  },
  {
    id: "install-verify-real-npm",
    title:
      "Opted-in install and checks through the interface with the real npm",
    requires: registryReachable,
    async run(ctx) {
      const a = await area(ctx, "verify");
      const s = await ctx.start(
        newArgs(a, "--verify", "--npm-cache", a.npmCache),
        { home: a.home },
      );
      await s.waitForText("YOUR PROJECT");
      await toReview(s);
      await pressCreate(s);
      await s.waitFor(
        "the verified result",
        (x) => /Verification: (passed|incomplete|failed)/.test(prose(x)),
        280_000,
      );
      ctx.expect(
        /Install: completed/.test(prose(s)) &&
          /Verification: passed/.test(prose(s)),
        `Verification did not pass:\n${s.text()}`,
      );
      await s.press("enter");
      ctx.expect((await s.waitExit()).code === 0, "The run did not exit 0.");
      await stat(join(a.out, "demo", "node_modules"));
      ctx.observe(
        "real npm install and verification passed through the interface",
      );
      await ctx.expectRestored(s);
    },
  },
  {
    id: "vite-creator-pipeline",
    title:
      "The official Vite creator pipeline runs through the interface when the registry is reachable",
    requires: registryReachable,
    async run(ctx) {
      const a = await area(ctx, "vite");
      const s = await ctx.start(
        [
          "new",
          "demo",
          "--app",
          "web",
          "--setup",
          "vite",
          "--channel",
          "fresh",
          "--output",
          a.out,
          "--cache",
          a.cache,
          "--npm-cache",
          a.npmCache,
        ],
        { home: a.home },
      );
      await s.waitForText("YOUR PROJECT");
      await toReview(s);
      await s.waitFor("a reviewed creator plan", (x) =>
        /vite|creator/i.test(prose(x)),
      );
      await pressCreate(s);
      await s.waitFor(
        "the creator result",
        (x) => /Source: (ready|not ready)/.test(prose(x)),
        280_000,
      );
      ctx.expect(
        /Source: ready/.test(prose(s)),
        `The creator pipeline did not complete:\n${s.text()}`,
      );
      await s.press("enter");
      await s.waitExit();
      await ctx.expectRestored(s);
      ctx.observe(
        "the official creator ran and the source was published through the interface",
      );
    },
  },
];
