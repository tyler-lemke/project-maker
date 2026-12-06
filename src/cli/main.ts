#!/usr/bin/env node
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Command, CommanderError } from "commander";
import { GENERATOR_VERSION, loadCatalog } from "../domain/catalog.js";
import { messageOf, ProjectError } from "../domain/errors.js";
import { readJson } from "../domain/json.js";
import { parseProfile } from "../domain/profile.js";
import {
  recommend,
  topologyLabels,
  type Recommendation,
} from "../domain/recommend.js";
import { captureArtifact } from "../setup/artifacts.js";
import { compose } from "../setup/compose.js";
import {
  applyPlanWith,
  planSettings,
  registerCatalogSetup,
  registerSetupCommands,
  setupOptions,
} from "./setup-commands.js";
import { draftFromOptions, intentOptions } from "./intent-options.js";
import { analyzeDraft } from "../application/intent.js";
import { generateSettingsFrom } from "../application/execute.js";
import { planFromDraft } from "../application/planning.js";
import type { ResolvedReview } from "../application/review.js";
import { registerMaintenance } from "./maintenance-commands.js";
import { registerRunsCommands } from "./runs-commands.js";
import { formatExecution } from "./execution-output.js";
import { resolveUiMode } from "./ui-mode.js";
import { diagnose } from "../setup/doctor.js";
import { parsePlan } from "../setup/contracts.js";
import { planRecommendation } from "../setup/planner.js";

type Options = Record<string, unknown>;
const program = new Command()
  .name("project-maker")
  .description(
    "Shape your project. Pick a sensible stack. Generate something that works.",
  )
  .version(GENERATOR_VERSION)
  .exitOverride();
program.configureOutput({ writeErr: () => {} });
const json = (value: unknown) =>
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
function profileOptions(command: Command): Command {
  return intentOptions(
    command
      .option(
        "--app <type>",
        "web, mobile, api, static, cli, extension, desktop",
      )
      .option(
        "--data-gb <number>",
        "Expected persisted data in GB (0–1,000,000)",
      )
      .option("--users <number>", "Monthly active customers (1–100,000,000)")
      .option("--lifetime <months>", "Project lifetime in months (0.25–120)")
      .option("--quality <number>", "Tooling quality slider (0–100)")
      .option("--team-size <number>", "Team headcount (1–1000)")
      .option("--architecture <type>", "auto, thin, modular, microservices")
      .option("--cloud <type>", "auto, local, managed, aws")
      .option("--preset <id>", "A curated starting profile")
      .option("--profile <path>", "Import a JSON profile")
      .option("--catalog <path>", "Replace recommendation policy and versions")
      .option("--json", "Output machine-readable JSON"),
  );
}
function printRecommendation(rec: Recommendation): void {
  console.log(`\n◈ ${rec.profile.name} · ${rec.stack.join(" + ")}\n`);
  console.log(
    `  Architecture  ${topologyLabels[rec.topology]}\n  Storage       ${rec.storage}${rec.storage === "postgres" ? ` (${rec.localStorage} for local development)` : ""}\n  Hosting       ${rec.hosting}\n  Tooling       ${rec.qualityTier}: ${rec.tooling.join(", ")}\n  Recipe        ${rec.recipe}\n`,
  );
  for (const decision of rec.decisions)
    console.log(`  ${decision.category}: ${decision.reason}`);
  console.log(
    `\n${rec.considerations.map((note) => `  • ${note}`).join("\n")}\n`,
  );
}
async function create(
  name: string | undefined,
  options: Options,
): Promise<void> {
  // Mode is settled before any input is read, planned or written.
  const mode = resolveUiMode(options, {
    stdinTTY: Boolean(process.stdin.isTTY),
    stdoutTTY: Boolean(process.stdout.isTTY),
    rawMode: typeof process.stdin.setRawMode === "function",
    term: process.env.TERM,
  });
  let draft = await draftFromOptions(options, name);
  let reviewed: ResolvedReview | undefined;
  if (mode === "interactive") {
    const { openWorkbenchDraft } = await import("../ui/workbench.js");
    const { resolveReview } = await import("../application/review.js");
    const { startGenerate } = await import("../application/execute.js");
    const edited = await openWorkbenchDraft(draft, {
      screenReader: Boolean(options.screenReader),
      // Create is only offered after an explicit resolution and review, and
      // then runs inside the interface, attached to the shared coordinator.
      resolver: resolveReview,
      executor: startGenerate,
    });
    if (!edited) {
      process.exitCode = 130;
      return;
    }
    if (edited.executed) {
      // The run finished inside the interface; leave a readable final record.
      const printed = formatExecution(
        edited.executed.status,
        edited.executed.result,
      );
      for (const line of printed.stdout) console.log(line);
      for (const line of printed.stderr) process.stderr.write(`${line}\n`);
      process.exitCode = printed.exitCode;
      return;
    }
    // Every edit (profile, requirements, features, policies, setup settings and
    // loaded inputs) arrives in the draft; the original flags are not read again.
    draft = edited.draft;
    reviewed = edited.resolved;
  }
  // The reviewed plan is applied exactly as shown; only headless runs plan now.
  const plan =
    reviewed?.plan ??
    (await planFromDraft(draft, planSettings(options, draft.execution.cache)))
      .plan;
  if (options.dryRun) {
    const prepared =
      plan.adapter === "builtin"
        ? captureArtifact(plan, compose(plan).files)
        : undefined;
    if (options.json)
      json({
        dryRun: true,
        recommendation: planRecommendation(plan),
        plan,
        ...(prepared
          ? { files: prepared.files }
          : { files: null, preview: "prospective" }),
      });
    else {
      printRecommendation(planRecommendation(plan));
      console.log(
        `Setup: ${plan.adapter}. Snapshot: ${plan.snapshot.verification}, discovered ${plan.snapshot.checkedAt}.\n${prepared ? `Would create ${prepared.files.length + 1} files` : "Prospective upstream setup; file inventory is captured after the creator runs"} in ${resolve(draft.execution.output ?? ".", plan.profile.name)}. No starter files written.\n${plan.sideEffects.join("\n")}`,
      );
    }
    return;
  }
  const result = await applyPlanWith(
    plan,
    generateSettingsFrom(draft),
    Boolean(options.json),
    reviewed?.review,
  );
  const target = result.created;
  if (options.saveProfile)
    await writeFile(
      String(options.saveProfile),
      `${JSON.stringify({ schemaVersion: 2, profile: plan.profile, requirements: plan.requirements, features: plan.features }, null, 2)}\n`,
      { flag: "wx" },
    );
  if (options.json)
    json({
      ...result,
      planId: plan.id,
      verification: "source-ready",
    });
  else {
    console.log(
      `\n  ✓ Created ${target}\n  ${result.recommendation.stack.join(" + ")} · ${result.recommendation.qualityTier}\n  Setup: ${plan.adapter} · source-ready · snapshot ${plan.snapshot.verification}\n  Artifact: ${result.artifact}\n\n  cd '${target.replaceAll("'", "'\\''")}'\n  ${result.installed ? "npm run dev" : "npm install\n  npm run dev"}\n\n  Read README.md for build and deployment instructions.\n`,
    );
  }
}
setupOptions(
  profileOptions(
    program
      .command("new [name]")
      .description("Open the slider workbench or generate a working starter"),
  ),
)
  .option("-y, --yes", "Generate from flags and catalog defaults")
  .option(
    "--dry-run",
    "Preview source creation; fresh discovery can cache metadata",
  )
  .option("--output <parent>", "Existing parent directory for the starter")
  .option(
    "--template-pack <path>",
    "Overlay a validated local JSON template pack",
  )
  .option(
    "--save-profile <path>",
    "Export selected profile (refuses an existing file)",
  )
  .option(
    "--ui <mode>",
    "auto (default), ink (interactive only) or plain (requires --yes or --dry-run)",
  )
  .option(
    "--screen-reader",
    "Render the interactive view as linear text without animation",
  )
  .option("--install", "Install npm dependencies after generation")
  .option(
    "--verify",
    "Install and run real checks, build and applicable runtime probes",
  )
  .action(create);
registerSetupCommands(program, profileOptions);
registerMaintenance(program, profileOptions);
registerRunsCommands(program);
profileOptions(
  program
    .command("recommend")
    .description("Explain the stack without generating files"),
).action(async (options: Options) => {
  const { effective, analysis } = analyzeDraft(await draftFromOptions(options));
  const rec = analysis.recommendation;
  if (options.json)
    json({
      ...rec,
      requirements: effective.requirements,
      features: analysis.features,
      setupAdapter: analysis.adapter,
    });
  else printRecommendation(rec);
});
program
  .command("presets")
  .description("Browse curated project profiles")
  .option("--catalog <path>")
  .option("--json")
  .action(async (options: Options) => {
    const catalog = await loadCatalog(options.catalog as string | undefined);
    if (options.json) json(catalog.presets);
    else
      for (const preset of catalog.presets)
        console.log(
          `${preset.id.padEnd(12)} ${preset.title}\n             ${preset.description}\n`,
        );
  });
const catalogCommand = program
  .command("catalog")
  .description("Export or validate interchangeable recommendation catalogs");
registerCatalogSetup(catalogCommand);
catalogCommand
  .command("export <path>")
  .description("Export bundled policy as editable JSON")
  .action(async (path: string) => {
    await writeFile(path, `${JSON.stringify(await loadCatalog(), null, 2)}\n`, {
      flag: "wx",
    });
    console.log(`Catalog exported to ${path}.`);
  });
catalogCommand
  .command("validate <path>")
  .description("Validate schema, rules and known generator capabilities")
  .option("--json")
  .action(async (path: string, options: Options) => {
    const catalog = await loadCatalog(path);
    recommend(catalog.defaultProfile, catalog);
    for (const preset of catalog.presets)
      recommend(parseProfile(preset.profile, catalog.defaultProfile), catalog);
    if (options.json)
      json({ valid: true, id: catalog.id, revision: catalog.revision });
    else
      console.log(
        `✓ ${catalog.title} · ${catalog.rules.length} rules. Run starter verification after changing versions.`,
      );
  });
program
  .command("doctor")
  .description("Check runtime and local prerequisites")
  .option("--output <parent>", "Check an output parent")
  .option("--plan <path>", "Diagnose a selected frozen recipe")
  .option("--json")
  .action(async (options: Options) => {
    const result = await diagnose(
      options.plan
        ? parsePlan(await readJson(String(options.plan), 8 * 1024 * 1024))
        : undefined,
      { output: options.output as string | undefined },
    );
    if (options.json) json(result);
    else
      for (const check of result.checks)
        console.log(
          `${check.status === "ready" ? "✓" : "·"} ${check.name}: ${check.detail}${check.status === "ready" ? "" : `\n  ${check.repair}`}`,
        );
    if (!result.ready) process.exitCode = 1;
  });
program.action(async () => {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    program.outputHelp();
    return;
  }
  await create(undefined, {});
});

try {
  await program.parseAsync();
} catch (error) {
  if (
    error instanceof CommanderError &&
    ["commander.helpDisplayed", "commander.version"].includes(error.code)
  )
    process.exitCode = 0;
  else {
    const failure =
      error instanceof ProjectError
        ? error
        : new ProjectError(
            error instanceof CommanderError ? error.code : "OPERATION_FAILED",
            messageOf(error),
            error instanceof CommanderError ? 2 : 1,
          );
    if (process.argv.includes("--json"))
      process.stderr.write(
        `${JSON.stringify({ error: { code: failure.code, message: failure.message, ...(failure.details === undefined ? {} : { details: failure.details }), ...("runId" in failure && typeof failure.runId === "string" ? { runId: failure.runId } : {}) } })}\n`,
      );
    else process.stderr.write(`Error: ${failure.message}\n`);
    process.exitCode = failure.exitCode;
  }
}
