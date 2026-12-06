import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
const execute = promisify(execFile);
const cli = resolve("src/cli/main.ts");
const run = (args: string[], cwd?: string) =>
  execute(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd,
    env: { ...process.env, NO_COLOR: "1" },
  });
it("prints useful help without a terminal and does not write", async () => {
  const result = await run([]);
  expect(result.stdout).toContain("recommend");
  expect(result.stdout).toContain("new");
});
it("has clean machine-readable recommendation output", async () => {
  const result = await run([
    "recommend",
    "--preset",
    "startup",
    "--quality",
    "25",
    "--json",
  ]);
  expect(JSON.parse(result.stdout)).toMatchObject({
    qualityTier: "balanced",
    topology: "modular",
  });
  expect(result.stderr).toBe("");
});
it("requires explicit noninteractive creation for JSON output", async () => {
  await expect(run(["new", "sample", "--json"])).rejects.toMatchObject({
    code: 2,
    stdout: "",
    stderr: expect.stringContaining("JSON_REQUIRES_NONINTERACTIVE"),
  });
});
it("dry-run does not mutate output, and malformed flags emit JSON errors", async () => {
  const dir = await mkdtemp(join(tmpdir(), "project-maker-cli-"));
  try {
    const result = await run([
      "new",
      "example",
      "--dry-run",
      "--json",
      "--output",
      dir,
    ]);
    expect(JSON.parse(result.stdout).dryRun).toBe(true);
    expect(await readdir(dir)).toEqual([]);
    try {
      await run([
        "new",
        "example",
        "--yes",
        "--users",
        "1oops",
        "--json",
        "--output",
        dir,
      ]);
      throw new Error("Expected failure");
    } catch (error) {
      const failure = error as { stderr: string; code: number };
      expect(failure.code).toBe(2);
      expect(JSON.parse(failure.stderr).error.code).toBe("INVALID_NUMBER");
    }
    expect(await readdir(dir)).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it("uses imported profiles without accidental option defaults", async () => {
  const dir = await mkdtemp(join(tmpdir(), "project-maker-profile-"));
  try {
    const path = join(dir, "profile.json");
    await writeFile(
      path,
      JSON.stringify({
        app: "cli",
        quality: 15,
        lifetimeMonths: 0.25,
        users: 42,
      }),
    );
    const result = await run(["recommend", "--profile", path, "--json"]);
    expect(JSON.parse(result.stdout)).toMatchObject({
      profile: { app: "cli", quality: 15, users: 42 },
      qualityTier: "prototype",
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
