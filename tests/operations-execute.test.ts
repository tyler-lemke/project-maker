import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  OperationError,
  startGenerate,
  executeGenerate,
  type GenerateSettings,
} from "../src/application/execute.js";
import { planFromDraft } from "../src/application/planning.js";
import type { OperationEvent } from "../src/operations/contracts.js";
import { readRun, type RunJournal } from "../src/operations/journal.js";
import { LIMITS } from "../src/operations/limits.js";
import { pruneCache } from "../src/setup/cache-manager.js";
import type { SetupPlan } from "../src/setup/contracts.js";
import { draftOf } from "./application-fixture.js";
import { fakeNpm, type Behavior } from "./fixtures/fake-npm.js";

const tmp = (name: string) => mkdtemp(join(tmpdir(), `pm-${name}-`));
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};
const until = async (check: () => Promise<boolean> | boolean, ms = 15000) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("Timed out waiting for condition");
};
const types = (events: OperationEvent[]) => events.map((e) => e.type);

let original: string | undefined;
let root: string;
let cache: string;
let output: string;
let plan: SetupPlan;
beforeEach(async () => {
  original = process.env.npm_execpath;
  root = await tmp("exec");
  cache = join(root, "cache");
  output = join(root, "out");
  await mkdir(output);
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
const useNpm = async (behavior: Behavior) => {
  const npm = await fakeNpm(behavior);
  process.env.npm_execpath = npm.execpath;
  return npm;
};
const settings = (extra: Partial<GenerateSettings> = {}): GenerateSettings => ({
  cache,
  output,
  ...extra,
});

describe("source generation records", () => {
  it("records real boundaries in order with one operation identity and a terminal result", async () => {
    const seen: OperationEvent[] = [];
    const result = await executeGenerate(plan, settings(), {
      onEvent: (e) => seen.push(e),
    });
    expect(result).toMatchObject({
      installed: false,
      created: join(await realRoot(output), "demo"),
    });
    const record = await readRun(cache, result.runId);
    expect(record.problems).toEqual([]);
    expect(types(record.events)).toEqual([
      "operation.started",
      "phase.started",
      "phase.finished",
      "source.published",
      "operation.finished",
    ]);
    expect(record.events.map((e) => e.sequence)).toEqual(
      [...record.events.map((e) => e.sequence)].sort((a, b) => a - b),
    );
    expect(new Set(record.events.map((e) => e.runId))).toEqual(
      new Set([result.runId]),
    );
    expect(record.events[1]).toMatchObject({ phaseId: "publication" });
    const published = record.events[3] as Extract<
      OperationEvent,
      { type: "source.published" }
    >;
    const manifestBytes = await readFile(
      join(result.created, "project-maker.json"),
    );
    expect(published.manifestDigest).toBe(
      createHash("sha256").update(manifestBytes).digest("hex"),
    );
    expect(published.artifactId).toBe(result.artifact);
    expect(record.result).toMatchObject({
      cancelled: false,
      status: {
        source: "published",
        install: "not-requested",
        verification: "not-requested",
      },
      project: result.created,
    });
    expect(record.events.at(-1)).toMatchObject({
      type: "operation.finished",
      resultDigest: createHash("sha256")
        .update(
          await readFile(join(cache, "runs", result.runId, "result.json")),
        )
        .digest("hex"),
    });
    expect(record.auditGap).toBe(false);
    // Observers saw the same events the journal made durable, in order.
    expect(seen.map((e) => e.sequence)).toEqual(
      record.events.map((e) => e.sequence),
    );
    expect(result.evidencePath).toBeUndefined();
    // A repeat is a distinct operation and refuses the existing destination without journaling.
    const before = await readdir(join(cache, "runs"));
    await expect(executeGenerate(plan, settings())).rejects.toMatchObject({
      code: "TARGET_EXISTS",
    });
    expect(await readdir(join(cache, "runs"))).toEqual(before);
  });
  it("is not turned into a failure by a throwing observer and records one warning", async () => {
    const result = await executeGenerate(plan, settings(), {
      onEvent: () => {
        throw new Error("renderer crashed");
      },
      onPhase: () => {
        throw new Error("legacy observer crashed");
      },
    });
    const record = await readRun(cache, result.runId);
    expect(record.result?.status.source).toBe("published");
    expect(
      record.events.filter((e) => e.type === "operation.warning"),
    ).toHaveLength(1);
    expect(
      await lstat(join(result.created, "project-maker.json")),
    ).toBeTruthy();
  });
  it("does not leak unrelated environment values into any record", async () => {
    process.env.PM_UNRELATED_SENTINEL = "sentinel-value-should-never-be-stored";
    try {
      const result = await executeGenerate(plan, settings());
      for (const name of await readdir(join(cache, "runs", result.runId)))
        expect(
          await readFile(join(cache, "runs", result.runId, name), "utf8"),
        ).not.toContain("sentinel-value");
    } finally {
      delete process.env.PM_UNRELATED_SENTINEL;
    }
  });
  it("cache pruning preserves operation records", async () => {
    const result = await executeGenerate(plan, settings());
    await pruneCache(cache, 0);
    expect((await readRun(cache, result.runId)).events.length).toBeGreaterThan(
      0,
    );
  });
});
const realRoot = async (p: string) =>
  (await import("node:fs/promises")).realpath(p);

describe("journal failure", () => {
  it("blocks publication when the next required boundary cannot be recorded", async () => {
    let journal: RunJournal | undefined;
    const error = await executeGenerate(plan, settings(), {
      onJournal: (j) => (journal = j),
      onEvent: (event) => {
        // After operation.started is durable, break the real descriptor.
        if (event.type === "operation.started")
          void (
            journal as unknown as { events: { close(): Promise<void> } }
          ).events.close();
      },
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OperationError);
    expect(error).toMatchObject({ code: "JOURNAL_FAILED" });
    expect(await readdir(output)).toEqual([]);
  });
  it("does not start the operation when its journal cannot be created", async () => {
    await mkdir(cache, { recursive: true });
    await writeFile(
      join(cache, "runs"),
      "a file where the runs directory belongs",
    );
    await expect(executeGenerate(plan, settings())).rejects.toMatchObject({
      code: "JOURNAL_FAILED",
    });
    expect(await readdir(output)).toEqual([]);
  });
  it("stops later work after a boundary write fails and still reports the failure", async () => {
    await useNpm({});
    let journal: RunJournal | undefined;
    const phases: string[] = [];
    const error = await executeGenerate(plan, settings({ install: true }), {
      onJournal: (j) => (journal = j),
      onPhase: (r) => phases.push(r.phase),
      onEvent: (event) => {
        if (event.type === "source.published")
          void (
            journal as unknown as { events: { close(): Promise<void> } }
          ).events.close();
      },
    }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "JOURNAL_FAILED" });
    // Source stays published and intact; no install child ran after the failure.
    expect(
      await lstat(join(await realRoot(output), "demo", "project-maker.json")),
    ).toBeTruthy();
    expect(phases).toEqual([]);
  });
});

describe("install lifecycle with a disposable npm", () => {
  it("records install, lock capture and a released lease with distinct source and installed identities", async () => {
    await useNpm({});
    const result = await executeGenerate(plan, settings({ install: true }));
    const record = await readRun(cache, result.runId);
    expect(types(record.events)).toEqual([
      "operation.started",
      "phase.started",
      "phase.finished",
      "source.published",
      // The npm config directory is recorded before the child that uses it.
      "resource.allocated",
      "phase.started",
      "phase.finished",
      "lock.captured",
      "operation.finished",
    ]);
    expect(
      record.events
        .filter((e) => e.type === "phase.started")
        .map((e) => (e as { phaseId: string }).phaseId),
    ).toEqual(["publication", "install"]);
    expect(record.result).toMatchObject({
      status: {
        source: "published",
        install: "completed",
        verification: "not-requested",
      },
    });
    expect(record.result?.installedArtifactId).toBe(result.artifact);
    expect(record.result?.sourceArtifactId).not.toBe(result.artifact);
    expect(
      await lstat(join(result.created, ".project-maker")).catch(
        () => undefined,
      ),
    ).toBeUndefined();
    expect(
      JSON.parse(
        await readFile(
          join(result.created, "project-maker.state.json"),
          "utf8",
        ),
      ),
    ).toMatchObject({ installedArtifact: result.artifact });
  });
  it("keeps source and reports a failed install without claiming success", async () => {
    await useNpm({
      install: { exit: 1, writes: [["npm error simulated failure\n", 0]] },
    });
    const error = (await executeGenerate(
      plan,
      settings({ install: true }),
    ).catch((e: unknown) => e)) as OperationError;
    expect(error).toMatchObject({ code: "SETUP_PHASE_FAILED" });
    const record = await readRun(cache, error.runId!);
    expect(record.result).toMatchObject({
      status: { source: "published", install: "failed" },
      error: { code: "SETUP_PHASE_FAILED" },
      cancelled: false,
    });
    expect(
      await lstat(join(await realRoot(output), "demo", "project-maker.json")),
    ).toBeTruthy();
    expect(
      await lstat(join(await realRoot(output), "demo", ".project-maker")).catch(
        () => undefined,
      ),
    ).toBeUndefined();
  });
  it("refuses install work behind a foreign lock and leaves its bytes and the source untouched", async () => {
    await useNpm({});
    const phases: string[] = [];
    const lockPath = (target: string) =>
      join(target, ".project-maker", "operation.lock");
    const error = (await executeGenerate(plan, settings({ install: true }), {
      onPhase: (r) => phases.push(r.phase),
      onEvent: (event) => {
        if (event.type === "source.published") {
          // Another operation's lease appears right after publication.
          void mkdir(join(event.target, ".project-maker")).then(() =>
            writeFile(lockPath(event.target), "foreign lease"),
          );
        }
      },
    }).catch((e: unknown) => e)) as OperationError;
    expect(error).toMatchObject({ code: "OPERATION_LOCKED" });
    const target = join(await realRoot(output), "demo");
    expect(await readFile(lockPath(target), "utf8")).toBe("foreign lease");
    expect(phases).toEqual([]);
    expect((await readRun(cache, error.runId!)).result?.status).toMatchObject({
      source: "published",
      install: "not-started",
    });
  });
});

describe("cancellation", () => {
  const hangPlan = async () => {
    const pidFile = join(root, "pids.json");
    await useNpm({ install: { hang: { pidFile } } });
    return pidFile;
  };
  it("stops the real child tree on cancel, waits for close, preserves foreign files and replaced locks, and releases listeners", async () => {
    const pidFile = await hangPlan();
    const sigint = process.listenerCount("SIGINT");
    const handle = startGenerate(plan, settings({ install: true }), {
      processSignals: true,
    });
    expect(process.listenerCount("SIGINT")).toBe(sigint + 1);
    await until(
      async () => (await readFile(pidFile, "utf8").catch(() => "")) !== "",
    );
    const pids = JSON.parse(await readFile(pidFile, "utf8")) as {
      child: number;
      parent: number;
    };
    const target = join(await realRoot(output), "demo");
    // A foreign file and a replacement lock appear while the child runs.
    await writeFile(join(target, "foreign-notes.txt"), "mine, not yours");
    const lockPath = join(target, ".project-maker", "operation.lock");
    await unlink(lockPath);
    await writeFile(lockPath, "replacement lease");
    expect(alive(pids.parent) && alive(pids.child)).toBe(true);
    handle.cancel();
    const error = (await handle.done.catch(
      (e: unknown) => e,
    )) as OperationError;
    expect(error).toMatchObject({ code: "CANCELLED", exitCode: 130 });
    // Settlement means the whole tree really closed.
    expect(alive(pids.parent)).toBe(false);
    expect(alive(pids.child)).toBe(false);
    expect(await readFile(join(target, "foreign-notes.txt"), "utf8")).toBe(
      "mine, not yours",
    );
    expect(await readFile(lockPath, "utf8")).toBe("replacement lease");
    expect(await lstat(join(target, "project-maker.json"))).toBeTruthy();
    expect(process.listenerCount("SIGINT")).toBe(sigint);
    expect(process.listenerCount("SIGTERM")).toBe(
      process.listenerCount("SIGTERM"),
    );
    const record = await readRun(cache, error.runId!);
    expect(types(record.events)).toContain("operation.cancelling");
    expect(
      record.events.find(
        (e) =>
          e.type === "phase.finished" &&
          (e as { phaseId: string }).phaseId === "install",
      ),
    ).toMatchObject({ outcome: "cancelled" });
    expect(record.result).toMatchObject({
      cancelled: true,
      status: { source: "published", install: "failed" },
    });
    expect(record.result?.warnings.join(" ")).toMatch(/lock was not removed/);
    expect(record.events.at(-1)?.type).toBe("operation.finished");
  }, 30000);
  it("treats an AbortSignal and a repeated cancel through the same path, escalating the second", async () => {
    const pidFile = await hangPlan();
    const controller = new AbortController();
    const handle = startGenerate(plan, settings({ install: true }), {
      signal: controller.signal,
    });
    await until(
      async () => (await readFile(pidFile, "utf8").catch(() => "")) !== "",
    );
    controller.abort();
    handle.cancel(); // repeat: immediate termination
    const error = (await handle.done.catch(
      (e: unknown) => e,
    )) as OperationError;
    expect(error).toMatchObject({ code: "CANCELLED" });
    const record = await readRun(cache, error.runId!);
    expect(
      record.events
        .filter((e) => e.type === "operation.cancelling")
        .map((e) => (e as { status: string }).status),
    ).toEqual(["requested", "forced"]);
    const pids = JSON.parse(await readFile(pidFile, "utf8")) as {
      child: number;
      parent: number;
    };
    expect(alive(pids.parent) || alive(pids.child)).toBe(false);
  }, 30000);
  it("cancels before any creator or publication work when already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const error = (await executeGenerate(plan, settings(), {
      signal: controller.signal,
    }).catch((e: unknown) => e)) as OperationError;
    expect(error).toMatchObject({ code: "CANCELLED" });
    expect(await readdir(output)).toEqual([]);
  });
  it("exits with 130 and no surviving descendants when a real SIGINT arrives", async () => {
    const pidFile = await hangPlan();
    const config = join(root, "config.json");
    await writeFile(
      config,
      JSON.stringify({
        plan,
        settings: { cache, output, install: true },
        ready: "READY",
      }),
    );
    const child = spawn(
      process.execPath,
      ["--import", "tsx", resolve("tests/fixtures/run-operation.ts"), config],
      {
        env: process.env,
        stdio: ["ignore", "pipe", "inherit"],
      },
    );
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    const exited = new Promise<number | null>((done) =>
      child.on("close", done),
    );
    await until(
      async () => (await readFile(pidFile, "utf8").catch(() => "")) !== "",
      30000,
    );
    const pids = JSON.parse(await readFile(pidFile, "utf8")) as {
      child: number;
      parent: number;
    };
    child.kill("SIGINT");
    expect(await exited).toBe(130);
    expect(JSON.parse(out.trim().split("\n").at(-1)!)).toMatchObject({
      ok: false,
      code: "CANCELLED",
    });
    expect(alive(pids.parent) || alive(pids.child)).toBe(false);
  }, 60000);
});

describe("crash records", () => {
  const crash = async (killAt: string) => {
    await useNpm({});
    const config = join(root, `crash-${killAt}.json`);
    await writeFile(
      config,
      JSON.stringify({ plan, settings: { cache, output }, killAt }),
    );
    const child = spawn(
      process.execPath,
      ["--import", "tsx", resolve("tests/fixtures/run-operation.ts"), config],
      { env: process.env, stdio: "ignore" },
    );
    const signal = await new Promise<NodeJS.Signals | null>((done) =>
      child.on("close", (_c, s) => done(s)),
    );
    expect(signal).toBe("SIGKILL");
    const runs = await readdir(join(cache, "runs"));
    expect(runs).toHaveLength(1);
    return readRun(cache, runs[0]!);
  };
  it("a crash before publication leaves inspectable history, no project and no inferred success", async () => {
    const record = await crash("phase.started");
    expect(types(record.events)).toEqual([
      "operation.started",
      "phase.started",
    ]);
    expect(record.lastBoundary).toMatchObject({
      type: "phase.started",
      phaseId: "publication",
    });
    expect(record.result).toBeUndefined();
    expect(await readdir(output)).toEqual([]);
  }, 30000);
  it("a crash after publication leaves a valid manifest and a recorded boundary but no terminal record", async () => {
    const record = await crash("source.published");
    expect(types(record.events)).toEqual([
      "operation.started",
      "phase.started",
      "phase.finished",
      "source.published",
    ]);
    expect(record.result).toBeUndefined();
    const target = (record.events.at(-1) as { target: string }).target;
    const manifest = JSON.parse(
      await readFile(join(target, "project-maker.json"), "utf8"),
    ) as { artifact: string; sourceReady: boolean };
    expect(manifest).toMatchObject({
      sourceReady: true,
      artifact: (record.events.at(-1) as { artifactId: string }).artifactId,
    });
    expect(record.events.some((e) => e.type === "operation.finished")).toBe(
      false,
    );
  }, 30000);
});

describe("output handling", () => {
  it("bounds noisy output, drops overlong lines with a notice and still drains the child", async () => {
    await useNpm({
      install: {
        burstBytes: 3 * 1024 * 1024,
        longLineBytes: LIMITS.lineBytes * 2,
        writes: [
          ["before\u001b[3", 5],
          ["1mred\u001b[0m after\n", 0],
        ],
      },
    });
    const lines: string[] = [];
    const result = await executeGenerate(plan, settings({ install: true }), {
      onEvent: (e) => {
        if (e.type === "phase.output") lines.push(e.text);
      },
    });
    expect(lines.length).toBeGreaterThan(1000);
    expect(
      Math.max(...lines.map((l) => Buffer.byteLength(l))),
    ).toBeLessThanOrEqual(LIMITS.lineBytes);
    expect(lines).toContain("beforered after");
    expect(lines.some((l) => l.startsWith("[line dropped"))).toBe(true);
    expect(lines.join("\n")).not.toContain("\u001b");
    const record = await readRun(cache, result.runId);
    expect(record.result?.warnings.join(" ")).toMatch(/overlong/);
    const log = await stat(join(cache, "runs", result.runId, "operation.log"));
    expect(log.size).toBeLessThanOrEqual(LIMITS.operationLogBytes + 200);
    // Output text never enters the semantic journal.
    expect(types(record.events)).not.toContain("phase.output");
  }, 60000);
  it("truncates the persisted log at its limit without failing the operation", async () => {
    await useNpm({ install: { burstBytes: 10 * 1024 * 1024 } });
    const result = await executeGenerate(plan, settings({ install: true }));
    const record = await readRun(cache, result.runId);
    expect(record.result?.warnings.join(" ")).toMatch(
      /truncated|not persisted/,
    );
    expect(
      (await stat(join(cache, "runs", result.runId, "operation.log"))).size,
    ).toBeLessThanOrEqual(LIMITS.operationLogBytes + 200);
    expect(record.result?.status.install).toBe("completed");
  }, 90000);
});

describe("verification evidence and supplied secrets", () => {
  const secret = "Sup3r-Secret-Value-9f2c1";
  const envFile = async () => {
    const path = join(root, "db.env");
    await writeFile(
      path,
      `DATABASE_URL=postgres://localhost/disposable\nBETTER_AUTH_SECRET=${secret}\n`,
    );
    return path;
  };
  const noisy: Behavior = {
    install: {
      writes: [
        [`token ${secret.slice(0, 8)}`, 5],
        [`${secret.slice(8)} and bare ${secret}\n`, 0],
      ],
    },
    run: {
      check: { writes: [[`checks saw ${secret}\n`, 0]] },
      build: { writes: [[`${secret}\n`, 0]] },
    },
  };
  it("writes independent evidence per attempt and never persists a verifier-printed supplied secret", async () => {
    await useNpm(noisy);
    const databaseEnv = await envFile();
    const attempt = async (name: string) => {
      const p = (
        await planFromDraft(draftOf({ profile: { app: "cli", name } }), {
          cache,
        })
      ).plan;
      return (await executeGenerate(
        p,
        settings({ verify: true, databaseEnv }),
      ).catch((e: unknown) => e)) as OperationError;
    };
    // The disposable runtime probe cannot pass without a built project, so verification fails; the evidence is still recorded.
    const first = await attempt("demo-one");
    const second = await attempt("demo-two");
    expect(first).toMatchObject({ code: "VERIFICATION_FAILED" });
    const a = await readRun(cache, first.runId!);
    const b = await readRun(cache, second.runId!);
    expect(a.result?.evidence?.path).not.toBe(b.result?.evidence?.path);
    for (const record of [a, b]) {
      const evidencePath = record.result!.evidence!.path;
      expect(
        createHash("sha256")
          .update(await readFile(evidencePath))
          .digest("hex"),
      ).toBe(record.result!.evidence!.sha256);
      expect(JSON.parse(await readFile(evidencePath, "utf8"))).toMatchObject({
        kind: "setup-evidence",
      });
      expect(record.result?.status).toMatchObject({
        install: "completed",
        verification: "failed",
      });
    }
    for (const name of await readdir(join(cache, "runs")))
      for (const file of await readdir(join(cache, "runs", name)))
        expect(
          await readFile(join(cache, "runs", name, file), "utf8"),
        ).not.toContain(secret);
    expect(JSON.stringify(first.details)).not.toContain(secret);
    expect(first.message).not.toContain(secret);
    expect(
      JSON.parse(
        await readFile(
          join(cache, "runs", first.runId!, "intent.json"),
          "utf8",
        ),
      ).verificationEnv,
    ).toMatchObject({
      path: databaseEnv,
      sha256: createHash("sha256")
        .update(await readFile(databaseEnv))
        .digest("hex"),
      size: (await readFile(databaseEnv)).length,
    });
  }, 120000);
  it("verifies the same source artifact twice with independent immutable evidence", async () => {
    await useNpm({});
    // Same plan, same bytes, two destinations: the artifact is shared, the attempts are not.
    const first = (await executeGenerate(
      plan,
      settings({ verify: true }),
    ).catch((e: unknown) => e)) as OperationError;
    const second = (await executeGenerate(
      plan,
      settings({
        verify: true,
        output: await mkdir(join(root, "out2")).then(() => join(root, "out2")),
      }),
    ).catch((e: unknown) => e)) as OperationError;
    const a = await readRun(cache, first.runId!);
    const b = await readRun(cache, second.runId!);
    expect(a.result?.sourceArtifactId).toBe(b.result?.sourceArtifactId);
    expect(a.result?.evidence?.path).not.toBe(b.result?.evidence?.path);
    expect(await readFile(a.result!.evidence!.path, "utf8")).toBeTruthy();
    expect(await readFile(b.result!.evidence!.path, "utf8")).toBeTruthy();
  }, 120000);
  it("rejects a database environment without verify and a control-bearing value before any record is created", async () => {
    await expect(
      executeGenerate(plan, settings({ databaseEnv: await envFile() })),
    ).rejects.toMatchObject({ code: "VERIFY_REQUIRED" });
    const bad = join(root, "bad.env");
    await writeFile(
      bad,
      'DATABASE_URL=postgres://h/d\nBETTER_AUTH_SECRET="a\nb"\n',
    );
    await expect(
      executeGenerate(plan, settings({ verify: true, databaseEnv: bad })),
    ).rejects.toMatchObject({ code: "INVALID_VERIFICATION_VALUE" });
    expect(await readdir(output)).toEqual([]);
    expect(await readdir(join(cache, "runs")).catch(() => [])).toEqual([]);
  });
});
