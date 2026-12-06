import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
const execute = promisify(execFile);
const cli = resolve("src/cli/main.ts");
const run = (args: string[]) =>
  execute(process.execPath, ["--import", "tsx", cli, ...args]);
it("explores recipes and applies the same team constraints to recommendation, planning and alternatives", async () => {
  const root = await mkdtemp(join(tmpdir(), "pm-policy-cli-"));
  const path = join(root, "policy.json");
  await writeFile(
    path,
    JSON.stringify({
      schemaVersion: 1,
      id: "team",
      allowedAdapters: ["builtin"],
      allowedChannels: ["verified"],
      minimumQuality: 90,
      preferredArchitecture: "modular",
    }),
  );
  const recipe = JSON.parse((await run(["recipes", "list", "--json"])).stdout);
  expect(recipe.recipes).toContain("web-next");
  expect(recipe.features.map((f: { id: string }) => f.id)).toContain("backend");
  const rec = JSON.parse(
    (
      await run([
        "recommend",
        "--app",
        "web",
        "--quality",
        "0",
        "--policy",
        path,
        "--json",
      ])
    ).stdout,
  );
  const plan = JSON.parse(
    (
      await run([
        "plan",
        "--app",
        "web",
        "--quality",
        "0",
        "--policy",
        path,
        "--json",
      ])
    ).stdout,
  );
  expect(plan.recipe).toBe(rec.recipe);
  expect(plan.profile.quality).toBe(90);
  expect(rec.qualityTier).toBe("rigorous");
  const choices = JSON.parse(
    (await run(["compare", "--app", "web", "--policy", path, "--json"])).stdout,
  );
  expect(choices.length).toBeGreaterThan(0);
  expect(
    choices.every((c: { adapter: string }) => c.adapter === "builtin"),
  ).toBe(true);
  await expect(
    run(["plan", "--channel", "fresh", "--policy", path, "--json"]),
  ).rejects.toMatchObject({
    code: 2,
    stderr: expect.stringContaining("POLICY_CHANNEL_DENIED"),
  });
  // Five sequential tsx process starts: allow for a loaded parallel suite.
}, 60000);
it("freezes, applies, exports and replays source through the CLI with clean JSON", async () => {
  const root = await mkdtemp(join(tmpdir(), "pm-setup-cli-"));
  const cache = join(root, "cache");
  const planPath = join(root, "plan.json");
  const planned = await run([
    "plan",
    "original",
    "--app",
    "cli",
    "--quality",
    "0",
    "--out",
    planPath,
    "--json",
  ]);
  const plan = JSON.parse(planned.stdout);
  expect(plan.preview).toBe("prospective");
  expect(plan.adapter).toBe("builtin");
  expect(planned.stderr).toBe("");
  const applied = await run([
    "apply",
    planPath,
    "--output",
    root,
    "--cache",
    cache,
    "--json",
  ]);
  const result = JSON.parse(applied.stdout);
  expect(result.installed).toBe(false);
  expect(applied.stderr).toBe("");
  await run([
    "artifact",
    "export",
    result.artifact,
    join(root, "exported"),
    "--cache",
    cache,
    "--json",
  ]);
  const replayed = await run([
    "artifact",
    "replay",
    join(root, "exported", "artifact.json"),
    "replayed",
    "--output",
    root,
    "--cache",
    join(root, "empty"),
    "--json",
  ]);
  expect(JSON.parse(replayed.stdout).sourceReady).toBe(true);
  expect(await readFile(join(root, "original", "src/main.ts"))).toEqual(
    await readFile(join(root, "replayed", "src/main.ts")),
  );
  const inventory = JSON.parse(
    (await run(["cache", "list", "--cache", cache, "--json"])).stdout,
  );
  expect(inventory.artifacts).toHaveLength(1);
  expect(inventory.dependencies).toBe("not assessed");
  await expect(
    run(["apply", planPath, "--output", root, "--cache", cache, "--json"]),
  ).rejects.toMatchObject({
    code: 2,
    stdout: "",
    stderr: expect.stringContaining("TARGET_EXISTS"),
  });
}, 60000);
