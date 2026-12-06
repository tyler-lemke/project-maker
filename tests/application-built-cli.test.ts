import { execFile } from "node:child_process";
import { cp, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";
import { alternativesFor } from "../src/application/alternatives.js";
import { analyzeDraft } from "../src/application/intent.js";
import { planFromDraft } from "../src/application/planning.js";
import { recipeCatalog } from "../src/application/recipes.js";
import { planScope } from "../src/setup/planner.js";
import { draftOf, teamPolicy } from "./application-fixture.js";

const execute = promisify(execFile);
let built = "";
let cache = "";
const cli = (args: string[]) =>
  execute(process.execPath, [join(built, "dist/cli/main.js"), ...args], {
    maxBuffer: 16 * 1024 * 1024,
  });
const json = async (args: string[]) => {
  const { stdout, stderr } = await cli([...args, "--json"]);
  // One JSON document on stdout, nothing else, and no terminal escapes.
  expect(stdout.endsWith("\n")).toBe(true);
  expect(stdout).not.toContain("\u001b");
  expect(stderr).toBe("");
  return JSON.parse(stdout);
};

// The compiled package, laid out as published: dist beside catalog.
beforeAll(async () => {
  built = await mkdtemp(join(tmpdir(), "pm-built-cli-"));
  cache = await mkdtemp(join(tmpdir(), "pm-built-cache-"));
  await execute(
    process.execPath,
    [
      resolve("node_modules/typescript/bin/tsc"),
      "-p",
      resolve("tsconfig.build.json"),
      "--outDir",
      join(built, "dist"),
    ],
    { cwd: resolve("."), maxBuffer: 16 * 1024 * 1024 },
  );
  await cp(resolve("catalog"), join(built, "catalog"), { recursive: true });
  await writeFile(
    join(built, "package.json"),
    JSON.stringify({ name: "built-cli", type: "module" }),
  );
  await symlink(resolve("node_modules"), join(built, "node_modules"));
}, 180_000);

describe("built CLI agrees with the typed services", () => {
  it("recommends the same stack and explanations", async () => {
    const policy = join(built, "policy.json");
    await writeFile(
      policy,
      JSON.stringify(
        teamPolicy({ minimumQuality: 90, preferredArchitecture: "modular" }),
      ),
    );
    const output = await json([
      "recommend",
      "--app",
      "web",
      "--quality",
      "10",
      "--policy",
      policy,
    ]);
    const { effective, analysis } = analyzeDraft(
      draftOf({
        profile: { app: "web", quality: 10 },
        policies: [
          teamPolicy({ minimumQuality: 90, preferredArchitecture: "modular" }),
        ],
      }),
    );
    const { requirements, features, setupAdapter, ...recommendation } = output;
    expect(recommendation).toEqual(
      JSON.parse(JSON.stringify(analysis.recommendation)),
    );
    expect(requirements).toEqual(effective.requirements);
    expect(features).toEqual(analysis.features);
    expect(setupAdapter).toBeUndefined();
    expect(recommendation.qualityTier).toBe("rigorous");
  });
  it("freezes plans with the same identity and scope, including implied dependencies", async () => {
    const output = await json([
      "plan",
      "--app",
      "mobile",
      "--sharing",
      "shared",
      "--workload",
      "batch",
      "--cache",
      cache,
    ]);
    const { plan } = await planFromDraft(
      draftOf({
        profile: { app: "mobile" },
        explicitRequirements: { sharing: "shared", workload: "batch" },
      }),
      { cache },
    );
    expect(output.id).toBe(plan.id);
    expect(output.features).toEqual(["backend"]);
    expect(planScope(output)).toEqual(planScope(plan));
    expect(output.createdAt).toEqual(expect.any(String));
  });
  it("compares the same alternatives under the same policies", async () => {
    const output = (await json([
      "compare",
      "--app",
      "api",
      "--architecture",
      "microservices",
    ])) as {
      tradeoff: string;
      adapter: string;
      features: string[];
      recommendation: { recipe: string };
    }[];
    const { alternatives } = alternativesFor(
      draftOf({ profile: { app: "api", architecture: "microservices" } }),
    );
    expect(
      output.map((c) => [c.tradeoff, c.adapter, c.recommendation.recipe]),
    ).toEqual(
      alternatives.map((a) => [a.tradeoff, a.adapter, a.recommendation.recipe]),
    );
    expect(output).toHaveLength(3);
    for (const choice of output)
      expect(Object.keys(choice)).toEqual([
        "tradeoff",
        "adapter",
        "features",
        "recommendation",
        "considerations",
        "verification",
      ]);
  });
  it("lists recipes with the unchanged result shape", async () => {
    const output = await json(["recipes", "list", "--cache", cache]);
    expect(output).toEqual(
      JSON.parse(JSON.stringify(recipeCatalog(undefined))),
    );
  });
  it("keeps JSON errors on stderr as one document with an unchanged exit code", async () => {
    await expect(
      cli(["recommend", "--app", "cli", "--rendering", "ssr", "--json"]),
    ).rejects.toMatchObject({
      code: 2,
      stdout: "",
      stderr: expect.stringMatching(/^\{"error":\{"code":"SSR_APP_CONFLICT"/),
    });
  });
});
