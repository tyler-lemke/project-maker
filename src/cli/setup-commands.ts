import { writeFile } from "node:fs/promises";
import type { Command } from "commander";
import { ProjectError } from "../domain/errors.js";
import { readJson } from "../domain/json.js";
import { recommend } from "../domain/recommend.js";
import {
  parsePlan,
  parseSnapshot,
  type SetupPlan,
} from "../setup/contracts.js";
import { adapterFor } from "../setup/registry.js";
import { resolveSnapshot } from "../setup/resolver.js";
import { promoteSnapshot, saveSnapshot } from "../setup/snapshots.js";
import { loadCatalog } from "../domain/catalog.js";
import { cacheInventory, pruneCache } from "../setup/cache-manager.js";
import {
  exportStoredArtifact,
  replayArtifact,
} from "../application/artifact-operations.js";
import {
  executeGenerate,
  type GenerateSettings,
} from "../application/execute.js";
import { planFromDraft, type PlanSettings } from "../application/planning.js";
import type { ExecutionReview } from "../application/review.js";
import { draftFromOptions } from "./intent-options.js";

export type Options = Record<string, unknown>;
export const printJson = (value: unknown): void => {
  process.stdout.write(JSON.stringify(value, null, 2) + "\n");
};
export function setupOptions(command: Command): Command {
  return command
    .option(
      "--setup <adapter>",
      "builtin, vite, expo, next (auto uses a supported upstream creator on the fresh channel)",
    )
    .option(
      "--channel <channel>",
      "verified or fresh; metadata candidates remain unverified",
    )
    .option("--snapshot <path>", "Use a frozen version snapshot")
    .option(
      "--database-env <file>",
      "Use explicit disposable database/auth configuration only for live verification",
    )
    .option(
      "--offline",
      "Use cached metadata, creator packages and artifacts only",
    )
    .option("--cache <directory>", "Project Maker metadata/source cache")
    .option(
      "--npm-cache <directory>",
      "npm dependency cache (separate from source artifacts)",
    );
}
/** Planning settings for the command line: progress goes to stderr, never stdout. */
export const planSettings = (
  options: Options,
  cache?: string,
): PlanSettings => ({
  ...((cache ?? options.cache)
    ? { cache: String(cache ?? options.cache) }
    : {}),
  onProgress: (message) => {
    if (!options.json) process.stderr.write(message + "\n");
  },
});
export function registerCatalogSetup(command: Command): void {
  command
    .command("refresh")
    .description("Discover compatible candidates without running a creator")
    .option("--setup <adapter>", "builtin, vite, expo or next")
    .option(
      "--features <list>",
      "Resolve feature dependencies: auth,jobs,uploads,backend",
    )
    .option("--catalog <path>")
    .option("--cache <directory>")
    .option("--offline")
    .option("--out <path>")
    .option("--json")
    .action(async (options: Options) => {
      const chosen = options.setup
        ? adapterFor(String(options.setup)).id
        : undefined;
      const features = options.features
        ? String(options.features).split(",")
        : [];
      if (
        features.some(
          (f) => !["auth", "jobs", "uploads", "backend"].includes(f),
        )
      )
        throw new ProjectError(
          "UNKNOWN_FEATURE",
          "Unknown feature in refresh.",
        );
      const snapshot = await resolveSnapshot(
        await loadCatalog(options.catalog as string | undefined),
        {
          cache: options.cache as string | undefined,
          offline: Boolean(options.offline),
          refresh: !options.offline,
          ...(chosen ? { adapters: [chosen] } : {}),
          features,
          onProgress: (message) => {
            if (!options.json) process.stderr.write(message + "\n");
          },
        },
      );
      const path = await saveSnapshot(
        snapshot,
        options.cache as string | undefined,
      );
      if (options.out)
        await writeFile(
          String(options.out),
          JSON.stringify(snapshot, null, 2) + "\n",
          { flag: "wx" },
        );
      if (options.json) printJson({ snapshot, path });
      else
        console.log(
          `Candidate ${snapshot.id}\nDiscovered ${snapshot.checkedAt}; unverified\nSaved ${options.out ?? path}. Use --snapshot to plan it, then catalog probe.`,
        );
    });
  setupOptions(
    command
      .command("probe <plan>")
      .description(
        "Run real creator/install/check/build/runtime evidence in a new target",
      ),
  )
    .option("--output <parent>")
    .option("--json")
    .action(async (path: string, options: Options) => {
      const plan = parsePlan(await readJson(path, 8 * 1024 * 1024));
      const result = await applyPlan(plan, { ...options, verify: true });
      if (options.json) printJson(result);
      else
        console.log(
          `Probe completed at ${result.created}. Evidence: ${result.evidencePath}. Unavailable checks remain unverified.`,
        );
    });
  command
    .command("promote <snapshot> <evidence>")
    .description("Explicitly promote a tuple after every required check passes")
    .option("--cache <directory>")
    .option("--json")
    .action(async (path: string, evidence: string, options: Options) => {
      const promoted = await promoteSnapshot(
        parseSnapshot(await readJson(path, 8 * 1024 * 1024)),
        await readJson(evidence),
        options.cache as string | undefined,
      );
      if (options.json)
        printJson({ promoted: promoted.id, scope: promoted.evidence?.scope });
      else
        console.log(
          `Promoted ${promoted.id} for ${promoted.evidence?.scope?.recipe}; runtime and scope limitations remain recorded.`,
        );
    });
}
export async function applyPlan(
  plan: SetupPlan,
  options: Options,
): ReturnType<typeof applyPlanWith> {
  return applyPlanWith(
    plan,
    {
      ...(options.output ? { output: String(options.output) } : {}),
      ...(options.cache ? { cache: String(options.cache) } : {}),
      ...(options.npmCache ? { npmCache: String(options.npmCache) } : {}),
      install: Boolean(options.install),
      verify: Boolean(options.verify),
      offline: Boolean(options.offline),
      ...(options.databaseEnv
        ? { databaseEnv: String(options.databaseEnv) }
        : {}),
    },
    Boolean(options.json),
  );
}
export async function applyPlanWith(
  plan: SetupPlan,
  settings: GenerateSettings,
  json: boolean,
  /** The review the person saw; when given it is validated before any effect. */
  review?: ExecutionReview,
): Promise<{
  created: string;
  artifact: string;
  artifactPath: string;
  installed: boolean;
  recommendation: ReturnType<typeof recommend>;
  runId: string;
  evidencePath?: string;
}> {
  const result = await executeGenerate(plan, settings, {
    ...(review ? { review } : {}),
    processSignals: true,
    onPhase: (phase) => {
      if (!json)
        process.stderr.write(
          `${phase.phase}: ${phase.status} (${Math.round(phase.durationMs)}ms)\n`,
        );
    },
  });
  return {
    created: result.created,
    artifact: result.artifact,
    artifactPath: result.artifactPath,
    installed: result.installed,
    recommendation: result.recommendation,
    runId: result.runId,
    ...(result.evidencePath ? { evidencePath: result.evidencePath } : {}),
  };
}
export function registerSetupCommands(
  program: Command,
  profileOptions: (command: Command) => Command,
): void {
  const cache = program
    .command("cache")
    .description(
      "Inspect source artifacts; dependency-cache completeness is separate",
    );
  cache
    .command("list")
    .option("--cache <directory>")
    .option("--json")
    .action(async (options: Options) => {
      const inventory = await cacheInventory(
        options.cache as string | undefined,
      );
      if (options.json)
        printJson({ ...inventory, dependencies: "not assessed" });
      else
        console.log(
          `${inventory.root}\n${inventory.artifacts.map((a) => `${a.id} ${a.recipe} ${a.lockCaptured ? "lock captured" : "source only"}`).join("\n")}\n${inventory.blobBytes} blob bytes; ${inventory.corrupt.length} corrupt records. Dependency cache completeness is not assessed.`,
        );
    });
  cache
    .command("prune")
    .description(
      "Explicitly remove old unreferenced blobs; retain all artifacts and creator staging",
    )
    .option("--cache <directory>")
    .option("--older-than <days>", "Minimum blob age in days", "30")
    .option("--json")
    .action(async (options: Options) => {
      const result = await pruneCache(
        options.cache as string | undefined,
        Number(options.olderThan),
      );
      if (options.json) printJson(result);
      else
        console.log(
          `Removed ${result.removed.length} unreferenced blobs (${result.bytes} bytes); preserved ${result.preservedArtifacts} artifacts.`,
        );
    });
  setupOptions(
    profileOptions(
      program
        .command("plan [name]")
        .description("Freeze a prospective setup without executing a creator"),
    ),
  )
    .option("--out <path>", "Save a frozen plan exclusively")
    .option("--template-pack <path>")
    .action(async (name: string | undefined, options: Options) => {
      const { plan } = await planFromDraft(
        await draftFromOptions(options, name),
        planSettings(options),
      );
      if (options.out)
        await writeFile(
          String(options.out),
          JSON.stringify(plan, null, 2) + "\n",
          { flag: "wx" },
        );
      if (options.json || !options.out) printJson(plan);
      else
        console.log(
          `Saved ${plan.id} to ${options.out}. Apply with project-maker apply '${options.out}'.`,
        );
    });
  setupOptions(
    program
      .command("apply <plan>")
      .description("Execute the exact reviewed inputs in a frozen plan"),
  )
    .option("--output <parent>")
    .option(
      "--install",
      "Install application dependencies after source publication",
    )
    .option("--verify", "Install and run real checks/build/runtime probes")
    .option("--json")
    .action(async (path: string, options: Options) => {
      if (options.setup || options.channel || options.snapshot)
        throw new ProjectError(
          "FROZEN_INPUTS",
          "Apply cannot override frozen inputs. Create a new plan instead.",
        );
      const result = await applyPlan(
        parsePlan(await readJson(path, 8 * 1024 * 1024)),
        options,
      );
      if (options.json) printJson(result);
      else
        console.log(
          `Created ${result.created}\nSource artifact: ${result.artifact}\ncd '${result.created.replaceAll("'", "'\\''")}'\n${result.installed ? "npm run dev" : "npm install\nnpm run dev"}`,
        );
    });
  const artifact = program
    .command("artifact")
    .description("Portable captured sources and deterministic replay");
  artifact
    .command("export <reference> <destination>")
    .option("--cache <directory>")
    .option("--json")
    .action(
      async (reference: string, destination: string, options: Options) => {
        const { path, runId } = await exportStoredArtifact(
          reference,
          destination,
          { cache: options.cache as string | undefined },
        );
        if (options.json) printJson({ exported: path, runId });
        else console.log(`Exported ${path}. Replay its artifact.json file.`);
      },
    );
  artifact
    .command("replay <reference> [name]")
    .option("--cache <directory>")
    .option("--output <parent>")
    .option("--json")
    .action(
      async (reference: string, name: string | undefined, options: Options) => {
        const replayed = await replayArtifact(reference, {
          cache: options.cache as string | undefined,
          ...(name ? { name } : {}),
          output: options.output as string | undefined,
        });
        const result = {
          created: replayed.path,
          artifact: replayed.artifactId,
          sourceReady: true,
          installed: false,
          lockCaptured: replayed.lockCaptured,
          runId: replayed.runId,
        };
        if (options.json) printJson(result);
        else
          console.log(
            `Replayed ${result.created}. ${result.lockCaptured ? "Captured dependency lock included." : "No dependency lock was captured; installation resolves transitive dependencies."}`,
          );
      },
    );
}
