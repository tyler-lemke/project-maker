import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { executeGenerate } from "../src/application/execute.js";
import { planFromDraft } from "../src/application/planning.js";
import { acquireProjectLock } from "../src/operations/lock.js";
import { draftOf } from "./application-fixture.js";
import { fakeNpm } from "./fixtures/fake-npm.js";

vi.setConfig({ testTimeout: 90000 });
const execute = promisify(execFile);
const cli = resolve("src/cli/main.ts");
let root: string;
let cache: string;
let env: NodeJS.ProcessEnv;
let runId: string;
let project: string;
let npmRoot: string;
const run = (args: string[]) =>
  execute(process.execPath, ["--import", "tsx", cli, ...args], { env });
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pm-cli-runs-"));
  cache = join(root, "cache dir");
  const output = join(root, "out dir");
  await mkdir(output);
  const npm = await fakeNpm({});
  npmRoot = npm.root;
  env = { ...process.env, NO_COLOR: "1", npm_execpath: npm.execpath };
  const previous = process.env.npm_execpath;
  process.env.npm_execpath = npm.execpath;
  const { plan } = await planFromDraft(
    draftOf({ profile: { app: "cli", name: "demo" } }),
    { cache },
  );
  const result = await executeGenerate(plan, { cache, output });
  if (previous === undefined) delete process.env.npm_execpath;
  else process.env.npm_execpath = previous;
  runId = result.runId;
  project = result.created;
});
const failure = (error: unknown) => {
  const e = error as { code: number; stdout: string; stderr: string };
  return { code: e.code, stdout: e.stdout, stderr: e.stderr };
};

describe("runs commands", () => {
  it("list and show print one JSON document without interface text and change nothing", async () => {
    const list = await run(["runs", "list", "--cache", cache, "--json"]);
    expect(list.stderr).toBe("");
    expect(list.stdout).not.toContain("\u001b");
    expect(JSON.parse(list.stdout)).toMatchObject({
      runs: [{ runId, variant: "generate", state: "complete" }],
    });
    const shown = await run([
      "runs",
      "show",
      runId,
      "--cache",
      cache,
      "--json",
    ]);
    expect(JSON.parse(shown.stdout)).toMatchObject({
      runId,
      retry: { eligible: true, actions: ["install", "verify"] },
      observed: { source: "verified" },
    });
    expect(
      await readFile(join(npmRoot, "calls.log"), "utf8").catch(() => ""),
    ).toBe("");
    const text = await run(["runs", "show", runId, "--cache", cache]);
    expect(text.stdout).toContain("Retry: allowed");
  });
  it("an empty or missing cache lists nothing and is not created", async () => {
    const missing = join(root, "none");
    expect(
      JSON.parse(
        (await run(["runs", "list", "--cache", missing, "--json"])).stdout,
      ),
    ).toEqual({ runs: [], skipped: 0, truncated: false });
    await expect(stat(missing)).rejects.toThrow();
    const error = failure(
      await run(["runs", "show", runId, "--cache", missing, "--json"]).catch(
        (e: unknown) => e,
      ),
    );
    expect(error.code).toBe(2);
    expect(JSON.parse(error.stderr).error.code).toBe("RUN_NOT_FOUND");
  });
  it("run ids are identities, never paths", async () => {
    const error = failure(
      await run([
        "runs",
        "show",
        "../../etc/passwd",
        "--cache",
        cache,
        "--json",
      ]).catch((e: unknown) => e),
    );
    expect(error.code).toBe(2);
    expect(JSON.parse(error.stderr).error.code).toBe("INVALID_RUN_ID");
  });
  it("retry needs an explicit action, then runs only install under a new run", async () => {
    const none = failure(
      await run(["runs", "retry", runId, "--cache", cache, "--json"]).catch(
        (e: unknown) => e,
      ),
    );
    expect(none.code).toBe(2);
    expect(JSON.parse(none.stderr).error.code).toBe("RETRY_ACTION_REQUIRED");
    const done = await run([
      "runs",
      "retry",
      runId,
      "--install",
      "--project",
      project,
      "--cache",
      cache,
      "--json",
    ]);
    const out = JSON.parse(done.stdout);
    expect(out).toMatchObject({
      retried: runId,
      status: { source: "published", install: "completed" },
    });
    expect(out.runId).not.toBe(runId);
    const calls = (await readFile(join(npmRoot, "calls.log"), "utf8"))
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l)[0]);
    expect(calls).toEqual(["install"]);
  });
  it("a blocked retry names its reason and changes nothing", async () => {
    await writeFile(join(project, "package.json"), "{}");
    const error = failure(
      await run([
        "runs",
        "retry",
        runId,
        "--install",
        "--cache",
        cache,
        "--json",
      ]).catch((e: unknown) => e),
    );
    expect(error.code).toBe(1);
    expect(JSON.parse(error.stderr).error.code).toBe("RETRY_BLOCKED");
    expect(
      await readFile(join(npmRoot, "calls.log"), "utf8").catch(() => ""),
    ).toBe("");
  });
  it("release-lock needs --yes and a proven-gone owner; a live lock survives", async () => {
    const held = await acquireProjectLock(
      project,
      "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    );
    const bytes = await readFile(held.path);
    const noYes = failure(
      await run([
        "runs",
        "release-lock",
        runId,
        "--project",
        project,
        "--cache",
        cache,
        "--json",
      ]).catch((e: unknown) => e),
    );
    expect(noYes.code).toBe(2);
    expect(JSON.parse(noYes.stderr).error.code).toBe("CONFIRMATION_REQUIRED");
    const live = failure(
      await run([
        "runs",
        "release-lock",
        runId,
        "--project",
        project,
        "--yes",
        "--cache",
        cache,
        "--json",
      ]).catch((e: unknown) => e),
    );
    // The owner is this very test process: alive, so the lock stays.
    expect(live.code).toBe(1);
    expect(JSON.parse(live.stderr).error.code).toBe("OWNER_ALIVE");
    expect(await readFile(held.path)).toEqual(bytes);
    const wrong = failure(
      await run([
        "runs",
        "release-lock",
        runId,
        "--project",
        root,
        "--yes",
        "--cache",
        cache,
        "--json",
      ]).catch((e: unknown) => e),
    );
    expect(JSON.parse(wrong.stderr).error.code).toBe("PROJECT_MISMATCH");
    await held.release();
  });
});
