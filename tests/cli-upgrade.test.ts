import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { acquireProjectLock } from "../src/operations/lock.js";
import {
  captureArtifact,
  publishArtifact,
  storeArtifact,
} from "../src/setup/artifacts.js";
import { textSources } from "../src/setup/compose.js";
import { fakeNpm } from "./fixtures/fake-npm.js";
import { fixturePlan } from "./setup-fixture.js";

vi.setConfig({ testTimeout: 90000 });
const execute = promisify(execFile);
const cli = resolve("src/cli/main.ts");
let root: string;
let cache: string;
let project: string;
let targetId: string;
let npmRoot: string;
let env: NodeJS.ProcessEnv;
const run = (args: string[]) =>
  execute(process.execPath, ["--import", "tsx", cli, ...args], { env });
const failure = (error: unknown) => {
  const e = error as { code: number; stdout: string; stderr: string };
  return { code: e.code, stdout: e.stdout, stderr: e.stderr };
};
beforeEach(async () => {
  const npm = await fakeNpm({});
  npmRoot = npm.root;
  env = { ...process.env, NO_COLOR: "1", npm_execpath: npm.execpath };
  root = await mkdtemp(join(tmpdir(), "pm cli up-"));
  cache = join(root, "cache dir");
  const plan = await fixturePlan();
  const base = textSources({
    "unchanged.ts": "old",
    "custom.ts": "base",
    "removed.ts": "remove",
  });
  const artifact = captureArtifact(plan, base);
  await storeArtifact(artifact, base, cache);
  project = await publishArtifact(artifact, base, { output: root });
  const next = textSources({
    "unchanged.ts": "new",
    "custom.ts": "upstream",
    "added.ts": "add",
  });
  const target = captureArtifact(plan, next);
  await storeArtifact(target, next, cache);
  targetId = target.id;
});

describe("upgrade commands", () => {
  it("plan and apply print one JSON document each, keep their shapes and record the run", async () => {
    const out = join(root, "review.json");
    const planned = await run([
      "upgrade",
      "plan",
      project,
      "--to",
      targetId,
      "--out",
      out,
      "--cache",
      cache,
      "--json",
    ]);
    expect(planned.stderr).toBe("");
    expect(planned.stdout).not.toContain("\u001b");
    expect(JSON.parse(planned.stdout)).toEqual(
      JSON.parse(await readFile(out, "utf8")),
    );
    const applied = await run([
      "upgrade",
      "apply",
      out,
      "--cache",
      cache,
      "--json",
    ]);
    expect(applied.stderr).toBe("");
    const result = JSON.parse(applied.stdout);
    expect(result).toMatchObject({
      project: expect.any(String),
      backup: expect.any(String),
      changed: expect.arrayContaining([
        "unchanged.ts",
        "added.ts",
        "removed.ts",
      ]),
    });
    expect(result.runId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await readFile(join(project, "unchanged.ts"), "utf8")).toBe("new");
    expect(
      await readFile(join(npmRoot, "calls.log"), "utf8").catch(() => ""),
    ).toBe("");
    const shown = JSON.parse(
      (await run(["runs", "show", result.runId, "--cache", cache, "--json"]))
        .stdout,
    );
    expect(shown).toMatchObject({ variant: "upgrade", state: "complete" });
  });
  it("the text output is unchanged", async () => {
    const out = join(root, "review.json");
    await run([
      "upgrade",
      "plan",
      project,
      "--to",
      targetId,
      "--out",
      out,
      "--cache",
      cache,
    ]);
    const applied = await run(["upgrade", "apply", out, "--cache", cache]);
    expect(applied.stdout).toMatch(
      /^Updated \d+ files\. Backups: .+\. Run npm install, npm run check and npm run build before use\./,
    );
  });
  it("a conflicted review is refused by the engine even when applied directly, and the project is untouched", async () => {
    await writeFile(join(project, "custom.ts"), "my edit");
    const out = join(root, "review.json");
    await run([
      "upgrade",
      "plan",
      project,
      "--to",
      targetId,
      "--out",
      out,
      "--cache",
      cache,
      "--json",
    ]);
    const before = await readdir(project);
    const error = failure(
      await run(["upgrade", "apply", out, "--cache", cache, "--json"]).catch(
        (e: unknown) => e,
      ),
    );
    expect(error.code).toBe(2);
    expect(JSON.parse(error.stderr).error.code).toBe("UPGRADE_REVIEW_REQUIRED");
    expect(await readFile(join(project, "unchanged.ts"), "utf8")).toBe("old");
    expect(
      (await readdir(project)).filter((n) => n !== ".project-maker"),
    ).toEqual(before.filter((n) => n !== ".project-maker"));
  });
  it("a held operation lock refuses the apply and survives", async () => {
    const out = join(root, "review.json");
    await run([
      "upgrade",
      "plan",
      project,
      "--to",
      targetId,
      "--out",
      out,
      "--cache",
      cache,
      "--json",
    ]);
    const held = await acquireProjectLock(
      project,
      "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    );
    const bytes = await readFile(held.path);
    const error = failure(
      await run(["upgrade", "apply", out, "--cache", cache, "--json"]).catch(
        (e: unknown) => e,
      ),
    );
    expect(JSON.parse(error.stderr).error.code).toBe("OPERATION_LOCKED");
    expect(await readFile(held.path)).toEqual(bytes);
    expect(await readFile(join(project, "unchanged.ts"), "utf8")).toBe("old");
    await held.release();
  });
  it("explicit Ink mode still conflicts with JSON output", async () => {
    const error = failure(
      await run(["new", "sample", "--ui", "ink", "--json"]).catch(
        (e: unknown) => e,
      ),
    );
    expect(error.code).toBe(2);
    expect(JSON.parse(error.stderr).error.code).toBe("UI_MODE_CONFLICT");
  });
});
