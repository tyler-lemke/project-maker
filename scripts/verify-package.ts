import { GENERATOR_VERSION } from "../src/domain/catalog.js";
import { execFile } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import assert from "node:assert/strict";

const execute = promisify(execFile);
const args = process.argv.slice(2);
const cacheIndex = args.indexOf("--cache");
const cache = cacheIndex >= 0 ? args[cacheIndex + 1] : undefined;
const offline = args.includes("--offline");
const env = {
  ...process.env,
  NODE_ENV: "test",
  NO_COLOR: "1",
  ...(cache ? { npm_config_cache: cache } : {}),
};
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const scratch = await mkdtemp(join(tmpdir(), "project-maker-package-"));
const root = process.cwd();
const reportDirectory = resolve(".verification");
const report: Record<string, unknown> = {
  version: GENERATOR_VERSION,
  checkedAt: new Date().toISOString(),
};
async function command(
  command: string,
  args: string[],
  cwd: string,
  extraEnv: Record<string, string> = {},
) {
  return execute(command, args, {
    cwd,
    env: { ...env, ...extraEnv },
    timeout: 180_000,
    maxBuffer: 4 * 1024 * 1024,
  });
}
try {
  const packed = await command(
    npm,
    ["pack", "--ignore-scripts", "--pack-destination", scratch, "--json"],
    root,
  );
  const packages = JSON.parse(packed.stdout) as {
    filename: string;
    size: number;
    integrity: string;
    files: { path: string }[];
  }[];
  const pkg = packages[0];
  assert(pkg, "npm pack returned no package");
  for (const path of [
    "README.md",
    "LICENSE",
    "docs/VALIDATION.md",
    "docs/SETUP.md",
    "docs/UPGRADES.md",
    "docs/terminal-validation-results.json",
    "catalog/default.json",
    "dist/cli/main.js",
    "dist/index.js",
    "dist/index.d.ts",
  ])
    assert(
      pkg.files.some((file) => file.path === path),
      "Missing packaged asset: " + path,
    );
  assert(
    !pkg.files.some(
      (file) =>
        file.path.startsWith("scripts/terminal-tests/") ||
        file.path.startsWith("node_modules/") ||
        file.path.startsWith(".beads/") ||
        file.path.endsWith(".env"),
    ),
  );
  await command(
    npm,
    [
      "install",
      join(scratch, pkg.filename),
      "--prefix",
      scratch,
      "--no-audit",
      "--no-fund",
      ...(offline ? ["--offline"] : []),
    ],
    scratch,
  );
  const bin = join(scratch, "node_modules/project-maker/dist/cli/main.js");
  const cli = async (args: string[]) =>
    command(process.execPath, [bin, ...args], scratch);
  const recommendation = JSON.parse(
    (await cli(["recommend", "--preset", "startup", "--json"])).stdout,
  );
  assert.equal(recommendation.recipe, "web-modular");
  assert.equal(
    (
      await command(
        process.platform === "win32"
          ? process.execPath
          : join(scratch, "node_modules/.bin/pmake"),
        process.platform === "win32" ? [bin, "--version"] : ["--version"],
        scratch,
      )
    ).stdout.trim(),
    GENERATOR_VERSION,
  );
  assert.equal((await cli(["doctor", "--json"])).stderr, "");
  // A production install carries no native terminal-test tooling.
  for (const name of ["node-pty", "@xterm"])
    await assert.rejects(
      stat(join(scratch, "node_modules", name)),
      { code: "ENOENT" },
      `${name} must not be installed with the package`,
    );
  // Headless commands never load the interactive stack.
  const seenFile = join(scratch, "seen.json");
  const preload = join(scratch, "record-imports.mjs");
  await writeFile(
    preload,
    `import { registerHooks } from "node:module";
import { writeFileSync } from "node:fs";
const seen = new Set();
registerHooks({ resolve(specifier, context, next) { seen.add(specifier); return next(specifier, context); } });
process.on("exit", () => writeFileSync(process.env.SEEN_FILE, JSON.stringify([...seen])));
`,
  );
  const cacheDir = join(scratch, "operations-cache");
  await command(
    process.execPath,
    ["--import", preload, bin, "recommend", "--preset", "startup", "--json"],
    scratch,
    { SEEN_FILE: seenFile },
  );
  const loaded = JSON.parse(await readFile(seenFile, "utf8")) as string[];
  assert(
    !loaded.includes("ink") && !loaded.includes("react"),
    "Headless startup loaded the interactive interface",
  );
  // New headless commands print one clean JSON document each.
  for (const argv of [
    ["runs", "list", "--cache", cacheDir, "--json"],
    ["cache", "list", "--cache", cacheDir, "--json"],
  ]) {
    const out = await cli(argv);
    JSON.parse(out.stdout);
    assert(!out.stdout.includes("\u001b") && out.stderr === "", argv.join(" "));
  }
  await assert.rejects(cli(["new", "x", "--ui", "ink", "--json"]), { code: 2 });
  await assert.rejects(
    stat(cacheDir),
    { code: "ENOENT" },
    "Read-only commands created a cache",
  );
  const teamPolicy = join(scratch, "team-policy.json");
  await writeFile(
    teamPolicy,
    JSON.stringify({
      schemaVersion: 1,
      id: "team",
      minimumQuality: 90,
      preferredArchitecture: "modular",
      allowedAdapters: ["builtin"],
      allowedChannels: ["verified"],
    }),
  );
  const policyRecommendation = JSON.parse(
    (
      await cli([
        "recommend",
        "--quality",
        "0",
        "--policy",
        teamPolicy,
        "--json",
      ])
    ).stdout,
  );
  const policyPlan = JSON.parse(
    (await cli(["plan", "--quality", "0", "--policy", teamPolicy, "--json"]))
      .stdout,
  );
  assert.equal(policyPlan.profile.quality, 90);
  assert.equal(policyRecommendation.recipe, policyPlan.recipe);
  const recipes = JSON.parse((await cli(["recipes", "list", "--json"])).stdout);
  assert(recipes.recipes.includes("web-next"));
  const choices = JSON.parse(
    (await cli(["compare", "--policy", teamPolicy, "--json"])).stdout,
  );
  assert(choices.length > 0);
  assert(
    choices.every(
      (choice: { adapter: string }) => choice.adapter === "builtin",
    ),
  );
  await assert.rejects(
    cli(["plan", "--channel", "fresh", "--policy", teamPolicy, "--json"]),
    { code: 2 },
  );
  report.teamPolicy =
    "installed CLI applies quality/topology/channel constraints consistently across recommend/plan/compare; recipes list works";
  report.package = {
    filename: pkg.filename,
    size: pkg.size,
    integrity: pkg.integrity,
  };
  report.outsideWorkspace =
    "installed tarball, both bins, catalog and doctor passed";
  console.log("[package] installed tarball and CLI passed outside workspace");

  const baseline = join(scratch, "baseline");
  await mkdir(baseline);
  await cli([
    "new",
    "smoke-cli",
    "--app",
    "cli",
    "--quality",
    "85",
    "--yes",
    "--json",
    "--output",
    baseline,
  ]);
  const source = await readFile(
    join(baseline, "smoke-cli/src/main.ts"),
    "utf8",
  );
  const customized = source.replace(
    "A little structure for your next good idea.",
    "Our team ships carefully.",
  );
  assert.notEqual(customized, source);
  const catalogFile = join(scratch, "catalog.json");
  await cli(["catalog", "export", catalogFile]);
  const catalog = JSON.parse(await readFile(catalogFile, "utf8"));
  catalog.id = "team-typescript";
  catalog.qualityTiers[3].min = 90;
  await writeFile(catalogFile, JSON.stringify(catalog));
  await cli(["catalog", "validate", catalogFile, "--json"]);
  const packFile = join(scratch, "pack.json");
  await writeFile(
    packFile,
    JSON.stringify({
      schemaVersion: 1,
      recipe: "cli-typescript",
      files: [{ path: "src/main.ts", content: customized }],
    }),
  );
  const generated = JSON.parse(
    (
      await cli([
        "new",
        "smoke-cli",
        "--app",
        "cli",
        "--quality",
        "85",
        "--catalog",
        catalogFile,
        "--template-pack",
        packFile,
        "--yes",
        "--json",
        "--output",
        scratch,
      ])
    ).stdout,
  );
  assert.equal(generated.recommendation.qualityTier, "production");
  assert.equal(generated.recommendation.catalog.id, "team-typescript");
  const starter = join(scratch, "smoke-cli");
  await command(
    npm,
    ["install", "--no-audit", "--no-fund", ...(offline ? ["--offline"] : [])],
    starter,
  );
  await command(npm, ["run", "check"], starter);
  await command(npm, ["run", "build"], starter);
  const app = join(starter, "dist/src/main.js");
  const data = join(scratch, "tasks.json");
  const runApp = (args: string[]) =>
    command(
      process.execPath,
      [app, "--data-file", data, "--json", ...args],
      scratch,
    );
  assert.match(
    (await command(process.execPath, [app, "--help"], scratch)).stdout,
    /Our team ships carefully/,
  );
  const task = JSON.parse((await runApp(["add", "Ship the MVP"])).stdout);
  assert.equal(task.title, "Ship the MVP");
  assert.equal(JSON.parse((await runApp(["list"])).stdout).length, 1);
  await runApp(["done", task.id]);
  assert.equal(JSON.parse((await runApp(["list"])).stdout)[0].completed, true);
  await runApp(["remove", task.id]);
  assert.deepEqual(JSON.parse((await runApp(["list"])).stdout), []);
  await assert.rejects(runApp(["done", "missing"]), { code: 1 });
  report.customStarter =
    "custom catalog changed the tool tier; pack replaced source; install, check, build and real CLI CRUD passed";
  console.log(
    "[package] custom catalog/pack and generated CLI persistence passed",
  );
  await mkdir(reportDirectory, { recursive: true });
  await copyFile(
    join(scratch, pkg.filename),
    join(reportDirectory, pkg.filename),
  );
  report.status = "passed";
} catch (error) {
  report.status = "failed";
  report.error = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
  console.error(report.error);
} finally {
  await mkdir(reportDirectory, { recursive: true });
  await writeFile(
    join(reportDirectory, "package-results.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  await rm(scratch, { recursive: true, force: true });
}
