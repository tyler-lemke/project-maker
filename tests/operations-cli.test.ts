import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { beforeEach, describe, expect, it } from "vitest";
import {
  exportStoredArtifact,
  replayArtifact,
} from "../src/application/artifact-operations.js";
import { executeGenerate } from "../src/application/execute.js";
import { planFromDraft } from "../src/application/planning.js";
import { readRun } from "../src/operations/journal.js";
import type { SetupPlan } from "../src/setup/contracts.js";
import { draftOf } from "./application-fixture.js";
import { fakeNpm } from "./fixtures/fake-npm.js";

const execute = promisify(execFile);
let root: string;
let cache: string;
let plan: SetupPlan;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pm-opcli-"));
  cache = join(root, "cache");
  await mkdir(join(root, "out"));
  plan = (
    await planFromDraft(draftOf({ profile: { app: "cli", name: "demo" } }), {
      cache,
    })
  ).plan;
});

describe("replay and export operations", () => {
  it("record their own completion events and never claim source publication", async () => {
    const generated = await executeGenerate(plan, {
      cache,
      output: join(root, "out"),
    });
    const exported = await exportStoredArtifact(
      generated.artifact,
      join(root, "exported"),
      { cache },
    );
    const replayed = await replayArtifact(
      join(root, "exported", "artifact.json"),
      {
        cache: join(root, "other-cache"),
        name: "copy",
        output: join(root, "out"),
      },
    );
    const exportRun = await readRun(cache, exported.runId);
    expect(exportRun.events.map((e) => e.type)).toEqual([
      "operation.started",
      "artifact.exported",
      "operation.finished",
    ]);
    expect(exportRun.intent).toMatchObject({
      variant: "export",
      artifactId: generated.artifact,
    });
    const replayRun = await readRun(join(root, "other-cache"), replayed.runId);
    expect(replayRun.events.map((e) => e.type)).toEqual([
      "operation.started",
      "artifact.replayed",
      "operation.finished",
    ]);
    expect(replayRun.result).toMatchObject({
      variant: "replay",
      project: replayed.path,
      status: { source: "published" },
    });
    expect(await readFile(join(replayed.path, "src/main.ts"), "utf8")).toBe(
      await readFile(join(generated.created, "src/main.ts"), "utf8"),
    );
  });
  it("records a refused existing destination as a failed attempt and preserves the destination", async () => {
    const generated = await executeGenerate(plan, {
      cache,
      output: join(root, "out"),
    });
    await exportStoredArtifact(generated.artifact, join(root, "exported"), {
      cache,
    });
    const error = await exportStoredArtifact(
      generated.artifact,
      join(root, "exported"),
      { cache },
    ).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "TARGET_EXISTS" });
    const runs = await Promise.all(
      (await readdir(join(cache, "runs"))).map((id) => readRun(cache, id)),
    );
    const failed = runs.find(
      (r) =>
        r.result?.variant === "export" && r.result.status.source === "failed",
    );
    expect(failed?.result?.error?.code).toBe("TARGET_EXISTS");
    expect(failed?.events.some((e) => e.type === "artifact.exported")).toBe(
      false,
    );
  });
});

describe("actual CLI error output with a supplied verification secret", () => {
  it("keeps the secret out of the JSON error, evidence, logs and result", async () => {
    const secret = "Cl1-Secret-Value-7d3a9";
    const npm = await fakeNpm({
      install: {
        writes: [
          [`password ${secret.slice(0, 6)}`, 5],
          [`${secret.slice(6)} then ${secret}\n`, 0],
        ],
      },
      run: {
        check: { writes: [[`${secret}\n`, 0]] },
        build: { writes: [[`built with ${secret}\n`, 0]] },
      },
    });
    const env = join(root, "db.env");
    await writeFile(
      env,
      `DATABASE_URL=postgres://localhost/disposable\nBETTER_AUTH_SECRET=${secret}\n`,
    );
    const failure = (await execute(
      process.execPath,
      [
        "--import",
        "tsx",
        resolve("src/cli/main.ts"),
        "new",
        "clidemo",
        "--app",
        "cli",
        "--yes",
        "--verify",
        "--database-env",
        env,
        "--output",
        join(root, "out"),
        "--cache",
        cache,
        "--json",
      ],
      { env: { ...process.env, npm_execpath: npm.execpath } },
    ).catch((e: { stdout: string; stderr: string; code: number }) => e)) as {
      stdout: string;
      stderr: string;
      code: number;
    };
    expect(failure.code).toBe(1);
    expect(failure.stdout).toBe("");
    const body = JSON.parse(failure.stderr.trim());
    expect(body.error.code).toBe("VERIFICATION_FAILED");
    expect(failure.stderr).not.toContain(secret);
    expect(body.error.details.evidencePath).toMatch(
      /runs\/[0-9a-f-]{36}\/evidence\.json$/,
    );
    for (const id of await readdir(join(cache, "runs")))
      for (const file of await readdir(join(cache, "runs", id)))
        expect(
          await readFile(join(cache, "runs", id, file), "utf8"),
        ).not.toContain(secret);
    const invalid = join(root, "invalid.env");
    await writeFile(
      invalid,
      'DATABASE_URL=postgres://h/d\nBETTER_AUTH_SECRET="two\nlines"\n',
    );
    const rejected = (await execute(
      process.execPath,
      [
        "--import",
        "tsx",
        resolve("src/cli/main.ts"),
        "new",
        "clidemo2",
        "--app",
        "cli",
        "--yes",
        "--verify",
        "--database-env",
        invalid,
        "--output",
        join(root, "out"),
        "--cache",
        cache,
        "--json",
      ],
      { env: process.env },
    ).catch((e: { stdout: string; stderr: string; code: number }) => e)) as {
      stdout: string;
      stderr: string;
      code: number;
    };
    expect(JSON.parse(rejected.stderr.trim()).error.code).toBe(
      "INVALID_VERIFICATION_VALUE",
    );
    expect(rejected.stderr).not.toMatch(/two|lines/);
    expect(rejected.code).toBe(2);
  }, 120000);
});
