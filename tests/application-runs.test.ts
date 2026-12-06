import { spawn } from "node:child_process";
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeGenerate, OperationError } from "../src/application/execute.js";
import { planFromDraft } from "../src/application/planning.js";
import { executeRetry, reviewRetry } from "../src/application/retry.js";
import { inspectRun, listRuns } from "../src/application/runs.js";
import { readRun } from "../src/operations/journal.js";
import {
  acquireProjectLock,
  hostInstance,
  inspectLock,
  releaseAbandonedLock,
} from "../src/operations/lock.js";
import type { SetupPlan } from "../src/setup/contracts.js";
import { draftOf } from "./application-fixture.js";
import { fakeNpm, type Behavior } from "./fixtures/fake-npm.js";

vi.setConfig({ testTimeout: 90000 });
const sha = (data: Buffer | string) =>
  createHash("sha256").update(data).digest("hex");
let original: string | undefined;
let root: string;
let cache: string;
let output: string;
let npm: Awaited<ReturnType<typeof fakeNpm>>;
let plan: SetupPlan;
beforeEach(async () => {
  original = process.env.npm_execpath;
  root = await mkdtemp(join(tmpdir(), "pm-runs-"));
  cache = join(root, "cache dir");
  output = join(root, "out dir");
  await mkdir(output);
  npm = await fakeNpm({});
  process.env.npm_execpath = npm.execpath;
  plan = (
    await planFromDraft(draftOf({ profile: { app: "cli", name: "demo" } }), {
      cache,
    })
  ).plan;
});
afterEach(() => {
  if (original === undefined) delete process.env.npm_execpath;
  else process.env.npm_execpath = original;
});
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
/** Generate a project; returns the run id even when the run failed. */
async function generate(
  settings: { install?: boolean; verify?: boolean } = {},
) {
  try {
    const result = await executeGenerate(plan, { cache, output, ...settings });
    return {
      runId: result.runId,
      project: result.created,
      error: undefined as unknown,
    };
  } catch (error) {
    const runId = (error as OperationError).runId!;
    const record = await readRun(cache, runId);
    return {
      runId,
      project: record.result?.project ?? join(await realRoot(), "demo"),
      error,
    };
  }
}
const realRoot = async () =>
  (await import("node:fs/promises")).realpath(output);
/** Everything under a folder as path → "mode:size:sha". */
async function tree(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (d: string, rel = ""): Promise<void> => {
    for (const name of (await readdir(d)).sort()) {
      const s = await lstat(join(d, name));
      if (s.isDirectory()) await walk(join(d, name), `${rel}${name}/`);
      else
        out[`${rel}${name}`] =
          `${s.mode}:${s.size}:${s.isFile() ? sha(await readFile(join(d, name))) : "link"}`;
    }
  };
  await walk(dir);
  return out;
}
const codes = async (runId: string) =>
  (await inspectRun(cache, runId)).retry.blockers.map((b) => b.code);

describe("read-only history", () => {
  it("lists and shows runs, reconciles disk state and leaves everything it reads unchanged", async () => {
    const made = await generate();
    const failed = await generate({ install: true }).catch(() => undefined);
    void failed;
    const beforeProject = await tree(made.project);
    const beforeCache = await tree(cache);
    const beforeCalls = await calls();
    const list = await listRuns(cache);
    expect(list.runs.map((r) => r.runId)).toContain(made.runId);
    expect(list.runs.find((r) => r.runId === made.runId)).toMatchObject({
      variant: "generate",
      state: "complete",
      declared: { source: "published", install: "not-requested" },
    });
    const shown = await inspectRun(cache, made.runId);
    expect(shown).toMatchObject({
      state: "complete",
      observed: { source: "verified", install: "not-captured" },
      lock: { state: "absent" },
      retry: { eligible: true, actions: ["install", "verify"], blockers: [] },
    });
    expect(shown.retry.freeze).toMatchObject({
      disposition: "no-lock",
      installedArtifactId: null,
    });
    expect(await tree(made.project)).toEqual(beforeProject);
    expect(await tree(cache)).toEqual(beforeCache);
    expect(await calls()).toEqual(beforeCalls);
  });
  it("does not create a cache and reports a missing run precisely", async () => {
    const missing = join(root, "nothing here");
    expect(await listRuns(missing)).toEqual({
      runs: [],
      skipped: 0,
      truncated: false,
    });
    await expect(
      inspectRun(missing, "11111111-2222-4333-8444-555555555555"),
    ).rejects.toMatchObject({ code: "RUN_NOT_FOUND" });
    await expect(stat(missing)).rejects.toThrow();
  });
  it("treats unsupported, corrupt and truncated records as history only", async () => {
    const made = await generate();
    const runs = join(cache, "runs");
    // A newer schema is inspectable but never retryable.
    const newer = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    await mkdir(join(runs, newer));
    await writeFile(
      join(runs, newer, "intent.json"),
      JSON.stringify({ schemaVersion: 2, kind: "operation-intent" }),
    );
    expect(await inspectRun(cache, newer)).toMatchObject({
      state: "unsupported",
      retry: { eligible: false },
    });
    expect(await codes(newer)).toEqual(["RUN_UNSUPPORTED"]);
    // A corrupt event line stops validation there and blocks retry.
    const corrupt = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    await mkdir(join(runs, corrupt));
    const intent = await readFile(
      join(runs, made.runId, "intent.json"),
      "utf8",
    );
    await writeFile(
      join(runs, corrupt, "intent.json"),
      intent.replace(made.runId, corrupt),
    );
    await writeFile(join(runs, corrupt, "events.ndjson"), "not json\n");
    expect(await inspectRun(cache, corrupt)).toMatchObject({
      state: "corrupt",
      retry: { eligible: false },
    });
    // A truncated final line is reported and earlier lines stay valid.
    const events = await readFile(
      join(runs, made.runId, "events.ndjson"),
      "utf8",
    );
    const truncated = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    await mkdir(join(runs, truncated));
    await writeFile(
      join(runs, truncated, "intent.json"),
      intent.replace(made.runId, truncated),
    );
    const kept = events
      .replaceAll(made.runId, truncated)
      .trimEnd()
      .split("\n")
      .slice(0, -1);
    await writeFile(
      join(runs, truncated, "events.ndjson"),
      kept.join("\n") + '\n{"schemaVersion":1,"runId"',
    );
    const shown = await inspectRun(cache, truncated);
    expect(shown.incompleteTail).toBeGreaterThan(0);
    expect(shown.state).toBe("incomplete");
    // A stray directory name is skipped, never read as a path.
    await mkdir(join(runs, "..%2f..%2fetc"));
    expect((await listRuns(cache)).skipped).toBeGreaterThanOrEqual(1);
  });
});

const reviewOf = (runId: string, extra: Record<string, unknown> = {}) =>
  reviewRetry(runId, { cache, ...extra });
const names = async (dir: string) => (await readdir(dir)).sort();

describe("conservative retry of install and checks", () => {
  it("retries an unchanged source-only project with a new run, new evidence identity and the original untouched", async () => {
    const made = await generate();
    const originalRun = await tree(join(cache, "runs", made.runId));
    const review = await reviewOf(made.runId);
    expect(review.disclosures.join(" ")).toMatch(
      /npm install, which resolves transitive dependencies anew/,
    );
    expect(await calls()).toEqual([]); // review executes nothing
    const result = await executeRetry(review);
    expect(result.runId).not.toBe(made.runId);
    expect(result.status).toEqual({
      source: "published",
      install: "completed",
      verification: "not-requested",
    });
    expect((await calls()).map((c) => c[0])).toEqual(["install"]);
    expect(
      JSON.parse(
        await readFile(join(made.project, "project-maker.state.json"), "utf8"),
      ),
    ).toMatchObject({
      kind: "project-state",
      installedArtifact: result.installedArtifactId,
    });
    const record = await readRun(cache, result.runId);
    expect(record.problems).toEqual([]);
    expect(record.intent).toMatchObject({
      variant: "retry",
      originalRunId: made.runId,
      target: made.project,
      install: true,
      verify: false,
    });
    expect(record.events.map((e) => e.type)).toEqual(
      expect.arrayContaining([
        "operation.started",
        "phase.started",
        "phase.finished",
        "lock.captured",
        "operation.finished",
      ]),
    );
    expect(record.result).toMatchObject({
      variant: "retry",
      status: result.status,
      installedArtifactId: result.installedArtifactId,
    });
    expect(await tree(join(cache, "runs", made.runId))).toEqual(originalRun);
    expect(await names(join(made.project))).not.toContain(".project-maker");
    // The retried project is now captured: a second retry is eligible and uses the captured lock.
    const again = await inspectRun(cache, made.runId);
    expect(again.retry.freeze).toMatchObject({ disposition: "captured-lock" });
  });
  it("uses npm ci for a captured lock and never refreshes it", async () => {
    const made = await generate({ install: true });
    const lock = await readFile(join(made.project, "package-lock.json"));
    const before = (await calls()).length;
    const result = await executeRetry(await reviewOf(made.runId));
    const after = (await calls()).slice(before);
    expect(after.map((c) => c[0])).toEqual(["ci"]);
    expect(await readFile(join(made.project, "package-lock.json"))).toEqual(
      lock,
    );
    expect(result.status.install).toBe("completed");
  });
  it("after a failed install the source is kept and a later retry succeeds, with independent run identities", async () => {
    await npm.set({
      install: { exit: 1, writes: [["npm ERR! network\n", 0]] },
    });
    const failed = await generate({ install: true });
    expect(failed.error).toBeInstanceOf(OperationError);
    const shown = await inspectRun(cache, failed.runId);
    expect(shown.declared).toMatchObject({
      source: "published",
      install: "failed",
    });
    expect(shown.retry.eligible).toBe(true);
    await npm.set({});
    const retried = await executeRetry(await reviewOf(failed.runId));
    expect(retried.status.install).toBe("completed");
    expect(retried.runId).not.toBe(failed.runId);
    expect((await readRun(cache, failed.runId)).result?.status.install).toBe(
      "failed",
    );
  });
  it("a failing retry records its own failure, keeps the source and releases the lease", async () => {
    const made = await generate();
    const review = await reviewOf(made.runId);
    await npm.set({ install: { exit: 1 } });
    const error = (await executeRetry(review).catch(
      (e: unknown) => e,
    )) as OperationError;
    expect(error).toMatchObject({ code: "SETUP_PHASE_FAILED" });
    const record = await readRun(cache, error.runId!);
    expect(record.result).toMatchObject({
      variant: "retry",
      status: { source: "published", install: "failed" },
    });
    expect(
      (await stat(join(made.project, "project-maker.json"))).isFile(),
    ).toBe(true);
    await expect(stat(join(made.project, ".project-maker"))).rejects.toThrow();
    expect((await inspectRun(cache, made.runId)).retry.eligible).toBe(true);
  });
  it("keeps unrelated files and generated output out of the comparison", async () => {
    const made = await generate();
    await writeFile(join(made.project, "notes.txt"), "mine");
    await mkdir(join(made.project, "node_modules", "x"), { recursive: true });
    await writeFile(join(made.project, "node_modules", "x", "i.js"), "x");
    expect((await inspectRun(cache, made.runId)).retry.eligible).toBe(true);
    await executeRetry(await reviewOf(made.runId));
    expect(await readFile(join(made.project, "notes.txt"), "utf8")).toBe(
      "mine",
    );
  });
  it("refuses a --project that is not the project the run created", async () => {
    const made = await generate();
    await expect(
      reviewOf(made.runId, { project: output }),
    ).rejects.toMatchObject({ code: "PROJECT_MISMATCH" });
    await expect(
      reviewOf(made.runId, { project: made.project }),
    ).resolves.toBeDefined();
  });
});

describe("every change to the source, lock or state blocks retry", () => {
  const blocked = async (
    runId: string,
    project: string,
    code: string | string[],
    before = true,
  ) => {
    const accepted = Array.isArray(code) ? code : [code];
    const shown = await codes(runId);
    expect(shown.some((c) => accepted.includes(c))).toBe(true);
    const callsBefore = (await calls()).length;
    const snapshot = before ? await tree(project) : undefined;
    await expect(reviewOf(runId)).rejects.toMatchObject({
      code: "RETRY_BLOCKED",
    });
    expect((await calls()).length).toBe(callsBefore);
    if (snapshot) expect(await tree(project)).toEqual(snapshot);
  };
  it.each([
    [
      "an edited source file",
      async (p: string) =>
        writeFile(join(p, "package.json"), '{"name":"edited"}\n'),
      "SOURCE_CHANGED",
    ],
    [
      "a deleted source file",
      async (p: string) => unlink(join(p, "package.json")),
      "SOURCE_MISSING",
    ],
    [
      "a hard-linked source file",
      async (p: string) =>
        link(join(p, "package.json"), join(p, "..", "alias.json")),
      "SOURCE_LINKED",
    ],
    [
      "a symlink in place of a file",
      async (p: string) => {
        await unlink(join(p, "package.json"));
        await symlink("/etc/hosts", join(p, "package.json"));
      },
      "SOURCE_LINKED",
    ],
    [
      "a changed executable bit",
      async (p: string) => chmod(join(p, "package.json"), 0o755),
      "SOURCE_MODE",
    ],
    [
      "a renamed-by-case file",
      async (p: string) =>
        rename(join(p, "package.json"), join(p, "Package.json")),
      ["SOURCE_CASE", "SOURCE_MISSING"],
    ],
    [
      "a changed completion manifest",
      async (p: string) => writeFile(join(p, "project-maker.json"), "{}"),
      "MANIFEST_MISMATCH",
    ],
    [
      "a deleted completion manifest",
      async (p: string) => unlink(join(p, "project-maker.json")),
      "MANIFEST_MISMATCH",
    ],
    [
      "an uncaptured lock file",
      async (p: string) =>
        writeFile(join(p, "package-lock.json"), '{"lockfileVersion":3}'),
      "UNCAPTURED_LOCK_PRESENT",
    ],
  ])("%s", async (_name, change, code) => {
    const made = await generate();
    await change(made.project);
    await blocked(made.runId, made.project, code);
    // The uncaptured lock is never deleted, even by an attempted retry.
    if (code === "UNCAPTURED_LOCK_PRESENT")
      expect(
        await readFile(join(made.project, "package-lock.json"), "utf8"),
      ).toBe('{"lockfileVersion":3}');
  });
  it.each([
    [
      "a changed captured lock",
      async (p: string) => writeFile(join(p, "package-lock.json"), "{}"),
      "LOCK_CHANGED",
    ],
    [
      "a deleted captured lock",
      async (p: string) => unlink(join(p, "package-lock.json")),
      "LOCK_CHANGED",
    ],
    [
      "a state for another source",
      async (p: string) => {
        const state = JSON.parse(
          await readFile(join(p, "project-maker.state.json"), "utf8"),
        );
        await writeFile(
          join(p, "project-maker.state.json"),
          JSON.stringify({ ...state, sourceArtifact: "0".repeat(64) }),
        );
      },
      "STATE_MISMATCH",
    ],
    [
      "a deleted state beside a lock",
      async (p: string) => unlink(join(p, "project-maker.state.json")),
      "UNCAPTURED_LOCK_PRESENT",
    ],
    [
      "a state that is a directory",
      async (p: string) => {
        await unlink(join(p, "project-maker.state.json"));
        await mkdir(join(p, "project-maker.state.json"));
      },
      "STATE_UNSAFE",
    ],
  ])("after install: %s", async (_name, change, code) => {
    const made = await generate({ install: true });
    expect((await inspectRun(cache, made.runId)).retry.eligible).toBe(true);
    await change(made.project);
    await blocked(made.runId, made.project, code);
  });
  it("a project changed after review makes the review stale before any journal or process exists", async () => {
    const made = await generate();
    const review = await reviewOf(made.runId);
    await writeFile(join(made.project, "package.json"), '{"name":"edited"}\n');
    const runsBefore = await names(join(cache, "runs"));
    await expect(executeRetry(review)).rejects.toMatchObject({
      code: "REVIEW_CHANGED",
    });
    expect(await names(join(cache, "runs"))).toEqual(runsBefore);
    expect(await calls()).toEqual([]);
    await expect(stat(join(made.project, ".project-maker"))).rejects.toThrow();
  });
  it("a tampered or different-npm review is refused", async () => {
    const made = await generate();
    const review = await reviewOf(made.runId);
    await expect(
      executeRetry({ ...review, verify: true }),
    ).rejects.toMatchObject({ code: "REVIEW_INVALID" });
    process.env.npm_execpath = (await fakeNpm({}, "99.2.0")).execpath;
    await expect(executeRetry(review)).rejects.toMatchObject({
      code: "RUNTIME_CHANGED",
    });
    expect(await calls()).toEqual([]);
  });
  it("a source artifact that left the cache is not recreated from anything", async () => {
    const made = await generate();
    const id = (await inspectRun(cache, made.runId)).retry.freeze!
      .sourceArtifactId;
    await unlink(join(cache, `artifact-${id}.json`));
    await blocked(made.runId, made.project, "CACHE_PROVENANCE_MISSING", false);
  });
});

const runChild = (args: string[], env: NodeJS.ProcessEnv = process.env) =>
  new Promise<{ stdout: string; code: number | null }>((done) => {
    const child = spawn(process.execPath, ["--import", "tsx", ...args], {
      env,
      stdio: ["ignore", "pipe", "inherit"],
    });
    let stdout = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.on("close", (code) => done({ stdout, code }));
  });
const until = async (check: () => Promise<boolean>, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("Timed out");
};
/** A lock record written by hand, as another process or machine might have left it. */
async function writeLock(project: string, record: Record<string, unknown>) {
  await mkdir(join(project, ".project-maker"), { mode: 0o700 });
  const bytes = Buffer.from(JSON.stringify(record) + "\n");
  await writeFile(join(project, ".project-maker", "operation.lock"), bytes, {
    mode: 0o600,
  });
  return bytes;
}
const lockRecord = async (over: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  runId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  token: "a".repeat(32),
  pid: 999999,
  hostInstance: await hostInstance(),
  createdAt: "2026-10-05T00:00:00.000Z",
  ...over,
});
const deadPid = async () => {
  const child = spawn(process.execPath, ["-e", ""]);
  const pid = child.pid!;
  await new Promise((r) => child.on("close", r));
  return pid;
};

describe("operation locks", () => {
  it("show leaves a live, foreign, malformed or abandoned lock and the host identity unchanged", async () => {
    const made = await generate();
    const hostFile = join(
      tmpdir(),
      `project-maker-host-${process.getuid?.() ?? "local"}`,
      "host-instance",
    );
    const hostBefore = await readFile(hostFile, "utf8");
    const cases: [string, Record<string, unknown> | string][] = [
      ["live", await lockRecord({ pid: process.pid })],
      [
        "foreign",
        await lockRecord({
          hostInstance: "12345678-1234-4234-8234-123456789abc",
        }),
      ],
      ["abandoned", await lockRecord({ pid: await deadPid() })],
      ["malformed", "{not a lock"],
    ];
    for (const [name, content] of cases) {
      await mkdir(join(made.project, ".project-maker"), { recursive: true });
      const path = join(made.project, ".project-maker", "operation.lock");
      const bytes =
        typeof content === "string"
          ? Buffer.from(content)
          : Buffer.from(JSON.stringify(content) + "\n");
      await writeFile(path, bytes);
      const shown = await inspectRun(cache, made.runId);
      expect(shown.retry.eligible, name).toBe(false);
      expect(
        shown.retry.blockers.map((b) => b.code),
        name,
      ).toContain("OPERATION_LOCKED");
      expect(shown.lock.releasable, name).toBe(name === "abandoned");
      expect(await readFile(path), name).toEqual(bytes);
      await expect(reviewOf(made.runId)).rejects.toMatchObject({
        code: "RETRY_BLOCKED",
      });
      await unlink(path);
    }
    expect(await readFile(hostFile, "utf8")).toBe(hostBefore);
  });
  it("releases only an abandoned lock whose same-host owner is provably gone, then retry is possible", async () => {
    const made = await generate();
    const bytes = await writeLock(
      made.project,
      await lockRecord({ pid: await deadPid() }),
    );
    const seen = await inspectLock(made.project);
    if (seen.state !== "present") throw new Error("expected a lock");
    expect(await releaseAbandonedLock(made.project, seen.identity)).toEqual({
      released: true,
    });
    await expect(stat(join(made.project, ".project-maker"))).rejects.toThrow();
    expect(bytes.length).toBeGreaterThan(0);
    expect(
      (await executeRetry(await reviewOf(made.runId))).status.install,
    ).toBe("completed");
  });
  it.each([
    [
      "a live owner",
      async () => lockRecord({ pid: process.pid }),
      "OWNER_ALIVE",
    ],
    [
      "another host",
      async () =>
        lockRecord({ hostInstance: "12345678-1234-4234-8234-123456789abc" }),
      "FOREIGN_HOST",
    ],
    [
      "a PID that cannot be probed",
      async () => lockRecord({ pid: 1 }),
      ["OWNER_UNKNOWN", "OWNER_ALIVE"],
    ],
  ])(
    "never releases the lock of %s and never signals anything",
    async (_name, make, code) => {
      const made = await generate();
      const bytes = await writeLock(made.project, await make());
      const seen = await inspectLock(made.project);
      if (seen.state !== "present") throw new Error("expected a lock");
      const kill = vi.spyOn(process, "kill");
      const result = await releaseAbandonedLock(made.project, seen.identity);
      expect(result.released).toBe(false);
      expect(Array.isArray(code) ? code : [code]).toContain(result.code);
      // Only the zero-signal existence probe is ever used.
      for (const call of kill.mock.calls) expect(call[1]).toBe(0);
      kill.mockRestore();
      expect(
        await readFile(join(made.project, ".project-maker", "operation.lock")),
      ).toEqual(bytes);
    },
  );
  it("preserves a malformed lock and a replacement that appeared after inspection", async () => {
    const made = await generate();
    await writeLock(made.project, "ignored" as never).catch(() => undefined);
    await unlink(join(made.project, ".project-maker", "operation.lock")).catch(
      () => undefined,
    );
    const bad = Buffer.from("{broken");
    await mkdir(join(made.project, ".project-maker"), { recursive: true });
    await writeFile(
      join(made.project, ".project-maker", "operation.lock"),
      bad,
    );
    const seen = await inspectLock(made.project);
    if (seen.state !== "present") throw new Error("expected a lock");
    expect(
      await releaseAbandonedLock(made.project, seen.identity),
    ).toMatchObject({ released: false, code: "LOCK_UNREADABLE" });
    expect(
      await readFile(join(made.project, ".project-maker", "operation.lock")),
    ).toEqual(bad);
    // A valid abandoned lock is inspected, then replaced by another valid one.
    await unlink(join(made.project, ".project-maker", "operation.lock"));
    await writeFile(
      join(made.project, ".project-maker", "operation.lock"),
      JSON.stringify(await lockRecord({ pid: await deadPid() })) + "\n",
    );
    const first = await inspectLock(made.project);
    if (first.state !== "present") throw new Error("expected a lock");
    const replacement = Buffer.from(
      JSON.stringify(
        await lockRecord({ pid: await deadPid(), token: "b".repeat(32) }),
      ) + "\n",
    );
    await unlink(join(made.project, ".project-maker", "operation.lock"));
    await writeFile(
      join(made.project, ".project-maker", "operation.lock"),
      replacement,
    );
    expect(
      await releaseAbandonedLock(made.project, first.identity),
    ).toMatchObject({ released: false, code: "LOCK_CHANGED" });
    expect(
      await readFile(join(made.project, ".project-maker", "operation.lock")),
    ).toEqual(replacement);
  });
  it("a linked or symlinked lock is unsafe and kept", async () => {
    const made = await generate();
    await mkdir(join(made.project, ".project-maker"), { recursive: true });
    const target = join(root, "elsewhere.lock");
    await writeFile(
      target,
      JSON.stringify(await lockRecord({ pid: await deadPid() })),
    );
    await symlink(
      target,
      join(made.project, ".project-maker", "operation.lock"),
    );
    expect(await inspectLock(made.project)).toMatchObject({ state: "unsafe" });
    expect((await inspectRun(cache, made.runId)).lock).toMatchObject({
      state: "unsafe",
      releasable: false,
    });
    expect(
      (
        await lstat(join(made.project, ".project-maker", "operation.lock"))
      ).isSymbolicLink(),
    ).toBe(true);
  });
  it("without a host identity record release proof is unavailable and none is created", async () => {
    const made = await generate();
    const bytes = await writeLock(
      made.project,
      await lockRecord({ pid: await deadPid() }),
    );
    const empty = await mkdtemp(join(tmpdir(), "pm-no-host-"));
    const previous = process.env.TMPDIR;
    process.env.TMPDIR = empty;
    try {
      const shown = await inspectRun(cache, made.runId);
      expect(shown.lock).toMatchObject({
        releasable: false,
        releaseBlocked: { code: "HOST_IDENTITY_UNAVAILABLE" },
      });
      expect(await readdir(empty)).toEqual([]);
    } finally {
      process.env.TMPDIR = previous;
    }
    expect(
      await readFile(join(made.project, ".project-maker", "operation.lock")),
    ).toEqual(bytes);
  });
  it("concurrent processes racing for the lease: exactly one wins and the file is the winner's", async () => {
    const made = await generate();
    const script = resolve("tests/fixtures/lock-race.ts");
    const racers = await Promise.all(
      Array.from({ length: 6 }, () => runChild([script, made.project, "600"])),
    );
    const first = racers.map(
      (r) =>
        JSON.parse(r.stdout.trim().split("\n")[0]!) as {
          ok: boolean;
          code?: string;
        },
    );
    expect(first.filter((r) => r.ok)).toHaveLength(1);
    expect(
      first.filter((r) => !r.ok).every((r) => r.code === "OPERATION_LOCKED"),
    ).toBe(true);
    await expect(stat(join(made.project, ".project-maker"))).rejects.toThrow();
  });
  it("a retry contends for the same lease and a live holder survives untouched", async () => {
    const made = await generate();
    const review = await reviewOf(made.runId);
    const held = await acquireProjectLock(
      made.project,
      "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    );
    const bytes = await readFile(held.path);
    await expect(executeRetry(review)).rejects.toMatchObject({
      code: "OPERATION_LOCKED",
    });
    expect(await readFile(held.path)).toEqual(bytes);
    expect(await calls()).toEqual([]);
    await held.release();
  });
});

describe("real crashed runs", () => {
  const crash = async (
    config: Record<string, unknown>,
    behavior: Behavior = {},
  ) => {
    await npm.set(behavior);
    const file = join(
      root,
      `crash-${Math.random().toString(16).slice(2)}.json`,
    );
    await writeFile(
      file,
      JSON.stringify({
        plan,
        settings: { cache, output, ...(config.settings as object) },
        killAt: config.killAt,
        ready: config.ready,
      }),
    );
    return file;
  };
  const latest = async () => (await listRuns(cache)).runs[0]!;
  it("a crash before the manifest leaves an incomplete record that can never authorize a retry", async () => {
    const file = await crash({ killAt: "phase.started" });
    const result = await runChild([
      resolve("tests/fixtures/run-operation.ts"),
      file,
    ]);
    expect(result.code).not.toBe(0); // killed
    const run = await latest();
    expect(run.state).toBe("incomplete");
    const shown = await inspectRun(cache, run.runId);
    expect(shown.retry).toMatchObject({ eligible: false });
    expect(shown.retry.blockers.map((b) => b.code)).toEqual([
      "SOURCE_NOT_PUBLISHED",
    ]);
    // Whatever (if anything) exists at the destination is not resumed or removed.
    await expect(reviewOf(run.runId)).rejects.toMatchObject({
      code: "RETRY_BLOCKED",
    });
    expect(await calls()).toEqual([]);
  });
  it("a crash after the manifest is incomplete history but the proven source can be retried", async () => {
    const file = await crash({
      killAt: "source.published",
      settings: { install: true },
    });
    await runChild([resolve("tests/fixtures/run-operation.ts"), file]);
    const run = await latest();
    expect(run.state).toBe("incomplete");
    const shown = await inspectRun(cache, run.runId);
    expect(shown).toMatchObject({
      observed: { source: "verified" },
      lock: { state: "absent" },
    });
    expect(shown.retry.eligible).toBe(true);
    const result = await executeRetry(await reviewOf(run.runId));
    expect(result.status.install).toBe("completed");
    expect((await readRun(cache, run.runId)).result).toBeUndefined(); // the crashed record is never rewritten
  });
  it("a crash during installation leaves its lease; release needs proof, then the retry runs", async () => {
    const pids = join(root, "pids.json");
    const file = await crash(
      { ready: "READY", settings: { install: true } },
      { install: { hang: { pidFile: pids } } },
    );
    const child = spawn(
      process.execPath,
      ["--import", "tsx", resolve("tests/fixtures/run-operation.ts"), file],
      { env: process.env, stdio: "ignore" },
    );
    const closed = new Promise((done) => child.on("close", done));
    await until(
      async () => (await readFile(pids, "utf8").catch(() => "")) !== "",
    );
    const { child: grandchild } = JSON.parse(await readFile(pids, "utf8")) as {
      child: number;
    };
    child.kill("SIGKILL");
    await closed;
    process.kill(grandchild, "SIGKILL");
    const run = await latest();
    const shown = await inspectRun(cache, run.runId);
    expect(shown.state).toBe("incomplete");
    expect(shown.lock).toMatchObject({ state: "present", releasable: true });
    expect(shown.retry.blockers.map((b) => b.code)).toEqual([
      "OPERATION_LOCKED",
    ]);
    await npm.set({});
    const seen = await inspectLock(shown.project!);
    if (seen.state !== "present") throw new Error("expected a lock");
    expect(await releaseAbandonedLock(shown.project!, seen.identity)).toEqual({
      released: true,
    });
    const result = await executeRetry(await reviewOf(run.runId));
    expect(result.status).toMatchObject({
      source: "published",
      install: "completed",
    });
  });
});

describe("generator mismatch", () => {
  it("is never retryable and names the remedy", async () => {
    const { planDigest } = await import("../src/setup/contracts.js");
    const { loadArtifact, captureArtifact, storeArtifact, publishArtifact } =
      await import("../src/setup/artifacts.js");
    const made = await generate();
    const source = await loadArtifact(
      (await inspectRun(cache, made.runId)).retry.freeze!.sourceArtifactId,
      cache,
    );
    const old = { ...source.artifact.plan, generatorVersion: "0.1.0" };
    old.id = planDigest(old);
    const artifact = captureArtifact(old, source.files);
    await storeArtifact(artifact, source.files, cache);
    const project = await publishArtifact(artifact, source.files, {
      output,
      name: "old-demo",
    });
    const { RunJournal } = await import("../src/operations/journal.js");
    const runId = "99999999-9999-4999-8999-999999999999";
    const journal = await RunJournal.create({
      cache,
      runId,
      intent: {
        schemaVersion: 1,
        kind: "operation-intent",
        variant: "generate",
        runId,
        createdAt: new Date().toISOString(),
        planId: old.id,
        recipe: old.recipe,
        adapter: "builtin",
        target: { parent: await realRoot(), name: "old-demo" },
        install: false,
        verify: false,
        offline: false,
        cache,
        npm: { path: "/x", version: "1.0.0" },
        runtime: plan.runtime,
      },
    });
    const manifest = await readFile(join(project, "project-maker.json"));
    await journal.append(
      {
        type: "operation.started",
        kind: "generate",
        runtime: plan.runtime,
      },
      1,
    );
    await journal.append(
      {
        type: "source.published",
        target: project,
        artifactId: artifact.id,
        manifestDigest: sha(manifest),
      },
      2,
    );
    await journal.close();
    const shown = await inspectRun(cache, runId);
    expect(shown.retry.blockers.map((b) => b.code)).toContain(
      "GENERATOR_MISMATCH",
    );
    expect(
      shown.retry.blockers.find((b) => b.code === "GENERATOR_MISMATCH")?.remedy,
    ).toMatch(/Replay the artifact/);
    await expect(reviewOf(runId)).rejects.toMatchObject({
      code: "RETRY_BLOCKED",
    });
  });
});

describe("verification retries keep independent evidence", () => {
  it("each verifying retry owns its evidence record, never reports unavailable stages as passed and never overwrites an earlier one", async () => {
    const made = await generate({ install: true });
    const first = (await executeRetry(
      await reviewOf(made.runId, { verify: true }),
    ).catch((e: unknown) => e)) as OperationError & { evidencePath?: string };
    const second = (await executeRetry(
      await reviewOf(made.runId, { verify: true }),
    ).catch((e: unknown) => e)) as OperationError;
    // The disposable npm cannot really build, so verification fails; what matters is the record.
    for (const outcome of [first, second])
      expect(outcome).toMatchObject({ code: "VERIFICATION_FAILED" });
    const runs = [first.runId!, second.runId!];
    expect(new Set(runs).size).toBe(2);
    const evidence = await Promise.all(
      runs.map(async (id) => ({
        id,
        result: (await readRun(cache, id)).result,
      })),
    );
    const paths = evidence.map((e) => e.result?.evidence?.path);
    expect(paths.every(Boolean)).toBe(true);
    expect(new Set(paths).size).toBe(2);
    for (const e of evidence) {
      expect(e.result).toMatchObject({
        variant: "retry",
        status: {
          source: "published",
          install: "completed",
          verification: "failed",
        },
      });
      const body = JSON.parse(
        await readFile(e.result!.evidence!.path, "utf8"),
      ) as { results: { stage: string; status: string }[] };
      expect(body.results.find((r) => r.stage === "browser")?.status).not.toBe(
        "passed",
      );
      expect(sha(await readFile(e.result!.evidence!.path))).toBe(
        e.result!.evidence!.sha256,
      );
    }
    expect(paths[0]).not.toBe(paths[1]);
    // The original generation's record is untouched and never gained evidence.
    expect((await readRun(cache, made.runId)).result?.evidence).toBeUndefined();
  });
});
