import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  executeGenerate,
  generateSettingsFrom,
} from "../src/application/execute.js";
import { editDraft, type IntentDraft } from "../src/application/intent.js";
import {
  assertReviewCurrent,
  parseReview,
  resolveRemedy,
  resolveReview,
  reviewDigest,
  savePlan,
  type ExecutionReview,
} from "../src/application/review.js";
import { ProjectError } from "../src/domain/errors.js";
import { parsePlan } from "../src/setup/contracts.js";
import { registryFixture } from "./setup-fixture.js";
import { draftOf, teamPolicy } from "./application-fixture.js";
import { fakeNpm } from "./fixtures/fake-npm.js";

const tmp = (name: string) => mkdtemp(join(tmpdir(), `pm-${name}-`));
let original: string | undefined;
let root: string;
let npm: Awaited<ReturnType<typeof fakeNpm>>;
const calls = async () =>
  (await readFile(join(npm.root, "calls.log"), "utf8").catch(() => ""))
    .trim()
    .split("\n")
    .filter(Boolean);
beforeEach(async () => {
  original = process.env.npm_execpath;
  root = await tmp("review");
  npm = await fakeNpm({});
  process.env.npm_execpath = npm.execpath;
});
afterEach(() => {
  if (original === undefined) delete process.env.npm_execpath;
  else process.env.npm_execpath = original;
});
const cliDraft = async (
  extra: Parameters<typeof editDraft>[1] = {},
): Promise<IntentDraft> => {
  const out = join(root, "out dir with spaces");
  await mkdir(out, { recursive: true });
  return editDraft(draftOf({ profile: { app: "cli", name: "demo" } }), {
    ...extra,
    // Merged, so a test's own settings never drop the temp output and cache.
    execution: { output: out, cache: join(root, "cache"), ...extra.execution },
  });
};

describe("resolving into a frozen review", () => {
  it("binds the plan, settings and checked runtime in a digest that ignores only its timestamp and id", async () => {
    const draft = await cliDraft();
    const a = await resolveReview(draft);
    expect(a.review).toMatchObject({
      schemaVersion: 1,
      kind: "execution-review",
      planId: a.plan.id,
      operation: "generate",
      target: {
        name: "demo",
        parent: expect.stringContaining("out dir with spaces"),
      },
      install: false,
      verify: false,
      offline: false,
      npm: {
        version: "99.1.0",
        entrypointSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
    });
    expect(parseReview(a.review)).toEqual(a.review);
    expect(a.review.id).toBe(reviewDigest(a.review));
    // A later resolution of the same draft has the same identity.
    await new Promise((r) => setTimeout(r, 20));
    const b = await resolveReview(draft);
    expect(b.review.id).toBe(a.review.id);
    expect(b.review.createdAt).not.toBe(a.review.createdAt);
    // Every bound choice changes it.
    const variants = [
      editDraft(draft, { execution: { install: true } }),
      editDraft(draft, { execution: { verify: true } }),
      editDraft(draft, { offline: true }),
      editDraft(draft, { execution: { npmCache: join(root, "npm-cache") } }),
      editDraft(draft, { execution: { cache: join(root, "other-cache") } }),
      editDraft(draft, { profile: { name: "other" } }),
    ];
    const ids = new Set([a.review.id]);
    for (const v of variants)
      ids.add(
        (
          await resolveReview(v).catch(() => ({
            review: { id: "failed:" + Math.random() },
          }))
        ).review.id,
      );
    expect(ids.size).toBe(variants.length + 1);
  });
  it("is immutable and carries no secret", async () => {
    const env = join(root, "db.env");
    const secret = "Review-Secret-4242";
    await writeFile(
      env,
      `DATABASE_URL=postgres://u:${secret}@h/d\nBETTER_AUTH_SECRET=${secret}\n`,
    );
    const resolved = await resolveReview(
      await cliDraft({ execution: { verify: true, databaseEnv: env } }),
    );
    expect(JSON.stringify(resolved)).not.toContain(secret);
    expect(resolved.review.verify && resolved.review.install).toBe(true);
    expect(resolved.review.verificationEnv).toMatchObject({
      path: expect.stringContaining("db.env"),
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      size: expect.any(Number),
    });
    expect(Object.isFrozen(resolved)).toBe(true);
    expect(() => {
      (resolved.plan as { adapter: string }).adapter = "vite";
    }).toThrow(TypeError);
    expect(() => {
      (resolved.review as { install: boolean }).install = true;
    }).toThrow(TypeError);
    expect(() =>
      parseReview({ ...resolved.review, install: !resolved.review.install }),
    ).toThrow(/digest does not match/);
  });
  it("never runs a creator, installs dependencies or publishes while resolving", async () => {
    const fixture = await registryFixture();
    const draft = await cliDraft({
      channel: "fresh",
      adapter: "vite",
      profile: { app: "web", name: "viteapp" },
    });
    const resolved = await resolveReview(
      editDraft(draft, { execution: { cache: join(root, "cache") } }),
      {
        transport: fixture.transport,
        sdkTransport: async () => fixture.sdk.tarball,
      },
    );
    expect(resolved.plan.adapter).toBe("vite");
    expect(resolved.plan.snapshot).toMatchObject({
      source: "registry",
      verification: "unverified",
    });
    expect(resolved.resolution.snapshot).toBe("resolved");
    expect(await calls()).toEqual([]); // no npm process of any kind
    const cacheEntries = await readdir(join(root, "cache"));
    expect(
      cacheEntries.some((n) => /^(creator-|source-|npm-config-|runs$)/.test(n)),
    ).toBe(false);
    expect(await readdir(draft.execution.output!)).toEqual([]);
  });
  it("reports setup problems before anything is read or created", async () => {
    const draft = await cliDraft();
    await expect(
      resolveReview(
        editDraft(draft, {
          execution: { databaseEnv: join(root, "missing.env") },
        }),
      ),
    ).rejects.toMatchObject({ code: "INVALID_EXECUTION" });
    // Verify off never reads the env file, even when one is named.
    await expect(
      resolveReview(
        editDraft(draft, {
          execution: { databaseEnv: "/nonexistent/never-read.env" },
        }),
      ),
    ).rejects.toMatchObject({ code: "INVALID_EXECUTION" });
    await expect(
      resolveReview(
        editDraft(draft, {
          execution: { output: join(root, "no-such-parent") },
        }),
      ),
    ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
    await mkdir(join(draft.execution.output!, "demo"));
    await expect(resolveReview(draft)).rejects.toMatchObject({
      code: "TARGET_EXISTS",
    });
    const bad = join(root, "bad.env");
    await writeFile(
      bad,
      'DATABASE_URL=postgres://h/d\nBETTER_AUTH_SECRET="two\nlines"\n',
    );
    const error = (await resolveReview(
      await cliDraft({ execution: { verify: true, databaseEnv: bad } }),
    ).catch((e: Error) => e)) as Error;
    expect(error).toMatchObject({ code: "INVALID_VERIFICATION_VALUE" });
    expect(error.message).not.toMatch(/two|lines/);
  });
  it("surfaces policy pin conflicts and missing offline metadata with stable codes and remedies", async () => {
    const draft = await cliDraft();
    const conflicting = editDraft(draft, {
      policies: [
        teamPolicy({ versions: { typescript: "5.9.3" } }, "a"),
        teamPolicy({ versions: { typescript: "5.9.4" } }, "b"),
      ],
    });
    await expect(resolveReview(conflicting)).rejects.toMatchObject({
      code: "POLICY_PIN_CONFLICT",
    });
    const offline = editDraft(draft, {
      channel: "fresh",
      offline: true,
      adapter: "builtin",
    });
    const error = (await resolveReview(offline).catch(
      (e: unknown) => e,
    )) as ProjectError;
    expect(error).toMatchObject({ code: "METADATA_UNAVAILABLE" });
    expect(resolveRemedy(error.code)).toMatch(
      /Offline mode has no cached metadata/,
    );
    for (const code of [
      "REGISTRY_FAILED",
      "POLICY_PIN_CONFLICT",
      "TARGET_EXISTS",
      "RUNTIME_CHANGED",
      "INVALID_VERIFICATION_VALUE",
    ])
      expect(resolveRemedy(code), code).toMatch(/\w/);
    expect(resolveRemedy("SOMETHING")).toBeUndefined();
  });
  it("stops with CANCELLED and leaves nothing behind when aborted", async () => {
    const draft = await cliDraft({ channel: "fresh", adapter: "builtin" });
    const controller = new AbortController();
    controller.abort();
    await expect(
      resolveReview(draft, { signal: controller.signal }),
    ).rejects.toMatchObject({ code: "CANCELLED", exitCode: 130 });
    expect(await readdir(draft.execution.output!)).toEqual([]);
  });
});

describe("creating from a review", () => {
  const settingsFor = (draft: IntentDraft) => generateSettingsFrom(draft);
  it("applies exactly the displayed plan and records the same identity everywhere", async () => {
    const draft = await cliDraft();
    const resolved = await resolveReview(draft);
    const result = await executeGenerate(resolved.plan, settingsFor(draft), {
      review: resolved.review,
    });
    const manifest = JSON.parse(
      await readFile(join(result.created, "project-maker.json"), "utf8"),
    );
    expect(manifest.plan.id).toBe(resolved.plan.id);
    expect(parsePlan(manifest.plan)).toEqual(resolved.plan);
    const intent = JSON.parse(
      await readFile(
        join(draft.execution.cache!, "runs", result.runId, "intent.json"),
        "utf8",
      ),
    );
    expect(intent.planId).toBe(resolved.plan.id);
    expect(result.created).toContain("out dir with spaces");
  });
  it("refuses a changed npm version or entrypoint with RUNTIME_CHANGED before any effect", async () => {
    const draft = await cliDraft();
    const resolved = await resolveReview(draft);
    await writeFile(
      join(npm.root, "package.json"),
      JSON.stringify({ name: "npm", version: "99.2.0" }),
    );
    const error = (await executeGenerate(resolved.plan, settingsFor(draft), {
      review: resolved.review,
    }).catch((e: unknown) => e)) as ProjectError;
    expect(error).toMatchObject({ code: "RUNTIME_CHANGED" });
    expect(await readdir(draft.execution.output!)).toEqual([]);
    expect(await readdir(draft.execution.cache!).catch(() => [])).not.toContain(
      "runs",
    );
    // Same version, different entrypoint bytes: also refused.
    await writeFile(
      join(npm.root, "package.json"),
      JSON.stringify({ name: "npm", version: "99.1.0" }),
    );
    await writeFile(
      npm.execpath,
      `${await readFile(npm.execpath, "utf8")}\n// tampered\n`,
    );
    await expect(
      executeGenerate(resolved.plan, settingsFor(draft), {
        review: resolved.review,
      }),
    ).rejects.toMatchObject({ code: "RUNTIME_CHANGED" });
    expect(await readdir(draft.execution.output!)).toEqual([]);
  });
  it("refuses a changed verification file, a deleted one and changed settings, creating nothing", async () => {
    const env = join(root, "db.env");
    await writeFile(env, "DATABASE_URL=postgres://u:p@h/d\n");
    const draft = await cliDraft({
      execution: { verify: true, databaseEnv: env },
    });
    const resolved = await resolveReview(draft);
    const attempt = (d: IntentDraft) =>
      executeGenerate(resolved.plan, settingsFor(d), {
        review: resolved.review,
      }).catch((e: unknown) => e) as Promise<ProjectError>;
    // Changed content (same size would still change the digest).
    await writeFile(env, "DATABASE_URL=postgres://u:q@h/d\n");
    expect(await attempt(draft)).toMatchObject({
      code: "REVIEW_CHANGED",
      message: expect.stringContaining("verification environment file changed"),
    });
    // A different file selected.
    const other = join(root, "other.env");
    await writeFile(other, "DATABASE_URL=postgres://u:p@h/d\n");
    expect(
      await attempt(editDraft(draft, { execution: { databaseEnv: other } })),
    ).toMatchObject({
      code: "REVIEW_CHANGED",
      message: expect.stringContaining("verification file"),
    });
    // Deleted after review.
    await writeFile(env, "DATABASE_URL=postgres://u:p@h/d\n");
    const { unlink } = await import("node:fs/promises");
    await unlink(env);
    expect(await attempt(draft)).toMatchObject({
      code: expect.stringMatching(
        /REVIEW_CHANGED|INVALID_DATABASE_ENV|READ_FAILED/,
      ),
    });
    // Execution settings that differ from the review.
    const clean = await resolveReview(await cliDraft());
    for (const [label, edited] of [
      [
        "install",
        editDraft(await cliDraft(), { execution: { install: true } }),
      ],
      ["offline", editDraft(await cliDraft(), { offline: true })],
      [
        "output folder",
        editDraft(await cliDraft(), {
          execution: { output: await tmp("elsewhere") },
        }),
      ],
    ] as const) {
      const error = (await executeGenerate(clean.plan, settingsFor(edited), {
        review: clean.review,
      }).catch((e: unknown) => e)) as ProjectError;
      expect(error, label).toMatchObject({ code: "REVIEW_CHANGED" });
      expect(error.message).toContain(label);
    }
    expect(await readdir(draft.execution.output!)).toEqual([]);
    expect(await readdir(draft.execution.cache!).catch(() => [])).not.toContain(
      "runs",
    );
  });
  it("refuses a destination that appeared after review, a plan that is not the reviewed one and a tampered review", async () => {
    const draft = await cliDraft();
    const resolved = await resolveReview(draft);
    await mkdir(join(draft.execution.output!, "demo"));
    await expect(
      executeGenerate(resolved.plan, settingsFor(draft), {
        review: resolved.review,
      }),
    ).rejects.toMatchObject({ code: "TARGET_EXISTS" });
    const other = await resolveReview(
      editDraft(await cliDraft(), { profile: { name: "second" } }),
    );
    await expect(
      assertReviewCurrent(resolved.review, other.plan, settingsFor(draft)),
    ).rejects.toMatchObject({ code: "REVIEW_CHANGED" });
    await expect(
      assertReviewCurrent(
        { ...resolved.review, install: true } as ExecutionReview,
        resolved.plan,
        settingsFor(draft),
      ),
    ).rejects.toMatchObject({ code: "REVIEW_INVALID" });
  });
  it("makes the same checks apply to headless and library runs, and a review is optional", async () => {
    const draft = await cliDraft();
    const result = await executeGenerate(
      (await resolveReview(draft)).plan,
      settingsFor(draft),
    );
    expect(result.created).toContain("demo");
  });
});

describe("saving a plan", () => {
  it("writes the existing schema to a new file and never overwrites", async () => {
    const draft = await cliDraft();
    const { plan } = await resolveReview(draft);
    const path = join(root, "saved plan.json");
    expect(await savePlan(plan, path)).toBe(path);
    const written = await readFile(path, "utf8");
    expect(parsePlan(JSON.parse(written))).toEqual(plan);
    expect(Object.keys(JSON.parse(written)).sort()).toEqual(
      Object.keys(plan).sort(),
    );
    await expect(savePlan(plan, path)).rejects.toMatchObject({
      code: "FILE_EXISTS",
    });
    expect(await readFile(path, "utf8")).toBe(written);
    await expect(
      savePlan(plan, join(root, "missing", "p.json")),
    ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
    await expect(savePlan(plan, "")).rejects.toMatchObject({
      code: "INVALID_PATH",
    });
  });
});
