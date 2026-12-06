import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  inspectArtifact,
  previewArtifactFile,
  readInventory,
  reviewArtifactOperation,
  runArtifactOperation,
  runDiagnostics,
} from "../src/application/inspection.js";
import { planFromDraft } from "../src/application/planning.js";
import { captureArtifact, storeArtifact } from "../src/setup/artifacts.js";
import { diagnose, toolProbe } from "../src/setup/doctor.js";
import type { Sources } from "../src/setup/compose.js";
import { draftOf } from "./application-fixture.js";
import { promoteFor } from "./fixtures/promoted.js";

let root: string;
let cache: string;
let id: string;
let files: Sources;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pm-inspect-"));
  cache = join(root, "cache dir");
  const { plan } = await planFromDraft(
    draftOf({ profile: { app: "cli", name: "demo" } }),
    { cache },
  );
  files = new Map([
    [
      "package.json",
      {
        data: Buffer.from('{"name":"demo","version":"1.0.0"}\n'),
        executable: false,
      },
    ],
    ["package-lock.json", { data: Buffer.from("{}\n"), executable: false }],
    [
      "bin/run.sh",
      {
        data: Buffer.from("#!/bin/sh\necho \u001b[31mhi\u001b[0m\n"),
        executable: true,
      },
    ],
    [
      "assets/blob.bin",
      { data: Buffer.from([0, 1, 2, 255, 0, 7]), executable: false },
    ],
  ]);
  const artifact = captureArtifact(plan, files);
  id = artifact.id;
  await storeArtifact(artifact, files, cache);
});

describe("diagnostics", () => {
  it("keeps required and optional apart and never claims native execution", async () => {
    const report = await runDiagnostics(undefined, { output: root });
    expect(report.nativeExecution).toBe("not performed");
    expect(report.scope).toEqual({ output: root });
    expect(report.checks.filter((c) => c.required).map((c) => c.name)).toEqual([
      "Node.js",
      "npm",
      "Output parent",
    ]);
    expect(report.ready).toBe(
      report.checks.every((c) => !c.required || c.status === "ready"),
    );
  });
  it("a missing optional tool does not make generation impossible", async () => {
    const { plan } = await planFromDraft(
      draftOf({ profile: { app: "mobile", name: "demo" } }),
      { cache },
    );
    const missing = { code: 127, output: "" };
    const report = await diagnose(plan, {
      output: root,
      probe: async () => missing,
    });
    const optional = report.checks.filter((c) => !c.required);
    expect(optional.length).toBeGreaterThan(0);
    expect(optional.every((c) => c.status !== "ready")).toBe(true);
    expect(report.ready).toBe(true);
    expect(report.nativeExecution).toBe("not performed");
  });
  it("stops a hung read-only probe promptly when cancelled", async () => {
    const controller = new AbortController();
    const started = Date.now();
    const probe = toolProbe(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000)"],
      controller.signal,
    );
    setTimeout(() => controller.abort(), 100);
    const result = await probe;
    expect(result.code).not.toBe(0);
    expect(Date.now() - started).toBeLessThan(2500);
    const cancelled = new AbortController();
    cancelled.abort();
    await expect(
      runDiagnostics(undefined, { output: root, signal: cancelled.signal }),
    ).rejects.toMatchObject({ code: "CANCELLED" });
  });
});

describe("inventory and artifact inspection are read-only", () => {
  const snapshot = async () => {
    const out: Record<string, string> = {};
    const walk = async (dir: string, rel = ""): Promise<void> => {
      for (const name of (await readdir(dir)).sort()) {
        const s = await lstat(join(dir, name));
        if (s.isDirectory()) await walk(join(dir, name), `${rel}${name}/`);
        else out[`${rel}${name}`] = `${s.size}:${s.mtimeMs}`;
      }
    };
    await walk(cache);
    return out;
  };
  it("lists artifacts with lock status and reports corrupt records without changing the cache", async () => {
    await writeFile(
      join(cache, `artifact-${"a".repeat(64)}.json`),
      "{not json",
    );
    const before = await snapshot();
    const inventory = await readInventory(cache);
    expect(inventory.dependencies).toBe("not assessed");
    expect(inventory.artifacts.map((a) => [a.id, a.lockCaptured])).toEqual([
      [id, true],
    ]);
    expect(inventory.corrupt).toEqual([`artifact-${"a".repeat(64)}.json`]);
    expect(await snapshot()).toEqual(before);
  });
  it("does not create a cache that does not exist", async () => {
    const missing = join(root, "nope");
    expect((await readInventory(missing)).artifacts).toEqual([]);
    await expect(inspectArtifact(id, missing)).rejects.toMatchObject({
      code: "ARTIFACT_UNAVAILABLE",
    });
    await expect(stat(missing)).rejects.toThrow();
  });
  it("describes files, modes, blobs and scoped evidence without hashing or executing", async () => {
    const before = await snapshot();
    const report = await inspectArtifact(id, cache);
    expect(report).toMatchObject({
      id,
      name: "demo",
      lockCaptured: true,
      recipe: expect.any(String),
    });
    expect(report.files.map((f) => [f.path, f.executable, f.blob])).toEqual(
      expect.arrayContaining([
        ["bin/run.sh", true, "present"],
        ["assets/blob.bin", false, "present"],
      ]),
    );
    expect(report.evidence.status).not.toBe("this-artifact");
    expect(report.evidence.label).not.toMatch(/passed|verified for/i);
    expect(await snapshot()).toEqual(before);
  });
  it("distinguishes an uncached artifact, a damaged record and a missing or altered blob", async () => {
    await expect(inspectArtifact("b".repeat(64), cache)).rejects.toMatchObject({
      code: "ARTIFACT_UNAVAILABLE",
    });
    await expect(inspectArtifact("nope", cache)).rejects.toMatchObject({
      code: "INVALID_ARTIFACT",
    });
    const sha = (await inspectArtifact(id, cache)).files.find(
      (f) => f.path === "package.json",
    )!.sha256;
    await unlink(join(cache, "blobs", sha));
    expect(
      (await inspectArtifact(id, cache)).files.find(
        (f) => f.path === "package.json",
      )!.blob,
    ).toBe("missing");
    await writeFile(join(cache, "blobs", sha), "x");
    expect(
      (await inspectArtifact(id, cache)).files.find(
        (f) => f.path === "package.json",
      )!.blob,
    ).toBe("invalid");
    await writeFile(join(cache, `artifact-${id}.json`), "{broken");
    await expect(inspectArtifact(id, cache)).rejects.toMatchObject({
      code: "CORRUPT_ARTIFACT",
    });
  });
  it("previews text sanitized, labels binary, verifies the digest and never changes identity", async () => {
    const text = await previewArtifactFile(id, "bin/run.sh", cache);
    expect(text).toMatchObject({ kind: "text", executable: true });
    expect(text.lines.join("\n")).not.toContain("\u001b");
    expect(text.lines.join("\n")).toContain("echo");
    const sha = (await inspectArtifact(id, cache)).files.find(
      (f) => f.path === "bin/run.sh",
    )!.sha256;
    expect(text.sha256).toBe(sha);
    expect(
      await previewArtifactFile(id, "assets/blob.bin", cache),
    ).toMatchObject({ kind: "binary", lines: [] });
    await expect(
      previewArtifactFile(id, "../etc/passwd", cache),
    ).rejects.toMatchObject({ code: "INVALID_ARTIFACT" });
    // A blob changed on disk is refused rather than shown.
    await chmod(join(cache, "blobs", sha), 0o600);
    await writeFile(
      join(cache, "blobs", sha),
      Buffer.alloc(files.get("bin/run.sh")!.data.length, 65),
    );
    await expect(
      previewArtifactFile(id, "bin/run.sh", cache),
    ).rejects.toMatchObject({ code: "CORRUPT_BLOB" });
  });
});

describe("reviewed export and replay", () => {
  it("exports and replays byte-identical files with modes, and replay keeps the captured name", async () => {
    const out = join(root, "out folder");
    await mkdir(out);
    const request = {
      kind: "replay",
      id,
      output: out,
      name: "renamed-copy",
      cache,
    } as const;
    const review = await reviewArtifactOperation(request);
    expect(review).toMatchObject({
      artifactId: id,
      fileCount: 4,
      executableCount: 1,
      capturedName: "demo",
      lockCaptured: true,
    });
    expect(review.collision).toBeUndefined();
    expect(await readdir(out)).toEqual([]); // reviewing creates nothing
    const result = await runArtifactOperation(request, review);
    expect(result.path).toBe(review.destination);
    for (const [path, file] of files) {
      expect(await readFile(join(result.path, path))).toEqual(file.data);
      expect(((await stat(join(result.path, path))).mode & 0o111) !== 0).toBe(
        file.executable,
      );
    }
    expect(
      JSON.parse(await readFile(join(result.path, "package.json"), "utf8"))
        .name,
    ).toBe("demo");
    expect(
      JSON.parse(
        await readFile(join(result.path, "project-maker.json"), "utf8"),
      ).profile.name,
    ).toBe("demo");
    // The same destination now collides, in review and at execution.
    expect((await reviewArtifactOperation(request)).collision?.code).toBe(
      "DESTINATION_EXISTS",
    );
    await expect(runArtifactOperation(request, review)).rejects.toMatchObject({
      code: "DESTINATION_EXISTS",
    });
    // Export of the same artifact reproduces its blobs byte for byte.
    const target = join(out, "exported-one");
    const exportRequest = {
      kind: "export",
      id,
      destination: target,
      cache,
    } as const;
    await runArtifactOperation(
      exportRequest,
      await reviewArtifactOperation(exportRequest),
    );
    for (const file of (await inspectArtifact(id, cache)).files)
      expect(await readFile(join(target, "blobs", file.sha256))).toEqual(
        await readFile(join(cache, "blobs", file.sha256)),
      );
    // The journal recorded both with accurate statuses.
    const runs = await readdir(join(cache, "runs"));
    expect(runs.length).toBe(2);
  });
  it("refuses an existing file, directory or symlink and reports a bad name or missing parent in review", async () => {
    const out = join(root, "o");
    await mkdir(out);
    await writeFile(join(out, "a-file"), "keep");
    await mkdir(join(out, "a-dir"));
    await symlink(join(out, "a-dir"), join(out, "a-link"));
    for (const name of ["a-file", "a-dir", "a-link"]) {
      const request = {
        kind: "export",
        id,
        destination: join(out, name),
        cache,
      } as const;
      const review = await reviewArtifactOperation(request);
      expect(review.collision?.code).toBe("DESTINATION_EXISTS");
      await expect(runArtifactOperation(request, review)).rejects.toMatchObject(
        { code: "DESTINATION_EXISTS" },
      );
    }
    expect(await readFile(join(out, "a-file"), "utf8")).toBe("keep");
    expect(await readdir(join(out, "a-dir"))).toEqual([]);
    expect(
      (
        await reviewArtifactOperation({
          kind: "replay",
          id,
          output: out,
          name: "Bad Name",
          cache,
        })
      ).collision?.code,
    ).toBe("INVALID_NAME");
    expect(
      (
        await reviewArtifactOperation({
          kind: "replay",
          id,
          output: join(root, "no parent"),
          cache,
        })
      ).collision?.code,
    ).toBe("INVALID_OUTPUT");
  });
  it("stops when the destination appears between review and run", async () => {
    const out = join(root, "late");
    await mkdir(out);
    const request = { kind: "replay", id, output: out, cache } as const;
    const review = await reviewArtifactOperation(request);
    await mkdir(join(out, "demo"));
    await expect(runArtifactOperation(request, review)).rejects.toMatchObject({
      code: "DESTINATION_EXISTS",
    });
    expect(await readdir(join(out, "demo"))).toEqual([]);
  });
});

describe("evidence is scoped to the selected artifact", () => {
  it("names the artifact a promotion was recorded for and gives no credit to another", async () => {
    const draft = draftOf({ profile: { app: "cli", name: "demo" } });
    const { cache: promotedCache, evidence } = await promoteFor(draft);
    const mine = await inspectArtifact(evidence.artifactId, promotedCache);
    expect(mine.evidence.status).toBe("this-artifact");
    expect(mine.evidence.stages.map((s) => s.stage)).toEqual(
      expect.arrayContaining(["install", "checks", "build"]),
    );
    // A different artifact in the same cache is not covered by that record.
    const { plan } = await planFromDraft(
      draftOf({ profile: { app: "cli", name: "other" } }),
      { cache: promotedCache },
    );
    const sources: Sources = new Map([
      [
        "package.json",
        { data: Buffer.from('{"name":"other"}\n'), executable: false },
      ],
    ]);
    const other = captureArtifact(plan, sources);
    await storeArtifact(other, sources, promotedCache);
    const theirs = await inspectArtifact(other.id, promotedCache);
    expect(theirs.evidence.status).toBe("other-artifact");
    expect(theirs.evidence.stages).toEqual([]);
    expect(theirs.evidence.detail).toContain(evidence.artifactId.slice(0, 12));
  });
});
