import type { Command } from "commander";
import { writeFile } from "node:fs/promises";
import { alternativesFor } from "../application/alternatives.js";
import { describeRecipe, recipeCatalog } from "../application/recipes.js";
import { loadCatalog } from "../domain/catalog.js";
import { ProjectError } from "../domain/errors.js";
import { readJson } from "../domain/json.js";
import { featureRegistry } from "../templates/features.js";
import { applyUpgradeOperation } from "../application/upgrades.js";
import { planUpgrade } from "../setup/upgrades.js";
import { verifiedSnapshot } from "../setup/snapshots.js";
import { draftFromOptions } from "./intent-options.js";
import { printJson, type Options } from "./setup-commands.js";

export function registerMaintenance(
  program: Command,
  profileOptions: (command: Command) => Command,
): void {
  const recipes = program
    .command("recipes")
    .description(
      "Explore implemented recipes, adapters, feature contracts and evidence",
    );
  recipes
    .command("list", { isDefault: true })
    .option("--catalog <path>")
    .option("--cache <directory>")
    .option("--json")
    .action(async (options: Options) => {
      const catalog = await loadCatalog(options.catalog as string | undefined);
      const snapshot = await verifiedSnapshot(
        catalog,
        options.cache as string | undefined,
      );
      const data = recipeCatalog(snapshot);
      if (options.json) printJson(data);
      else {
        for (const a of data.adapters)
          console.log(
            `${a.id.padEnd(8)} ${a.title}\n         Apps: ${a.apps.join(", ")} · ${a.creator?.package ?? "source renderer"}${a.creator ? ` ${a.creator.range}` : ""}\n         ${typeof a.verification === "string" ? a.verification : JSON.stringify(a.verification)}`,
          );
        console.log(
          `\nFeatures: ${featureRegistry.map((f) => f.id).join(", ")}\n${data.limitations.join("\n")}`,
        );
      }
    });
  recipes
    .command("show <id>")
    .description(
      "Describe one implemented recipe: adapters, features and evidence scope",
    )
    .option("--catalog <path>")
    .option("--cache <directory>")
    .option("--json")
    .action(async (id: string, options: Options) => {
      // The id is looked up in the code registry; it is never used as a path.
      const catalog = await loadCatalog(options.catalog as string | undefined);
      const detail = describeRecipe(
        id,
        catalog,
        await verifiedSnapshot(catalog, options.cache as string | undefined),
      );
      if (options.json) printJson(detail);
      else {
        console.log(
          `${detail.id}: ${detail.app}, ${detail.architecture} architecture, ${detail.rendering} rendering`,
        );
        console.log(
          `Adapters: ${detail.adapters.map((a) => `${a.id}${a.creator ? ` (${a.creator.package} ${a.creator.range})` : ""}`).join(", ")}`,
        );
        for (const f of detail.features)
          console.log(
            `  ${f.id.padEnd(8)} ${f.supported ? "supported" : `not supported: ${f.reason}`}`,
          );
        for (const l of detail.verificationLimits)
          console.log(`  ${l.stage.padEnd(8)} ${l.status}: ${l.detail}`);
        console.log(
          `Evidence: ${detail.evidence.label}. ${detail.evidence.detail}`,
        );
        for (const note of [...detail.limitations, ...detail.notes])
          console.log(`- ${note}`);
      }
    });
  profileOptions(
    program
      .command("compare")
      .description(
        "Compare up to three viable choices under the same requirements and policies",
      ),
  ).action(async (options: Options) => {
    const { alternatives } = alternativesFor(await draftFromOptions(options));
    if (!alternatives.length)
      throw new ProjectError(
        "NO_VIABLE_CHOICES",
        "The requirements and policies exclude all implemented alternatives.",
      );
    const results = alternatives.map((a) => ({
      tradeoff: a.tradeoff,
      adapter: a.adapter,
      features: a.features,
      recommendation: a.recommendation,
      considerations: a.considerations,
      verification:
        "Prospective; use plan and catalog probe for execution evidence",
    }));
    if (options.json) printJson(results);
    else
      for (const result of results)
        console.log(JSON.stringify(result, null, 2));
  });
  const upgrade = program
    .command("upgrade")
    .description("Review managed source changes against captured baselines");
  upgrade
    .command("plan <project>")
    .requiredOption("--to <artifact>")
    .requiredOption("--out <file>")
    .option("--cache <directory>")
    .option("--keep-local <paths...>", "Explicitly preserve named local edits")
    .option("--json")
    .action(async (project: string, options: Options) => {
      const review = await planUpgrade(project, String(options.to), {
        cache: options.cache as string | undefined,
        keepLocal: options.keepLocal as string[] | undefined,
      });
      await writeFile(
        String(options.out),
        JSON.stringify(review, null, 2) + "\n",
        { flag: "wx" },
      );
      if (options.json) printJson(review);
      else
        console.log(
          `Saved ${options.out}. ${review.changes.filter((f) => f.action === "conflict").length} conflicts; ${review.blockers.length} manual migration blockers. Review the file actions before upgrade apply.`,
        );
    });
  upgrade
    .command("apply <review>")
    .option("--cache <directory>")
    .option("--json")
    .action(async (path: string, options: Options) => {
      const applied = await applyUpgradeOperation(
        await readJson(path, 8 * 1024 * 1024),
        {
          ...(options.cache ? { cache: String(options.cache) } : {}),
          processSignals: true,
        },
      );
      const result = {
        project: applied.project,
        backup: applied.backup,
        changed: applied.changed,
        runId: applied.runId,
      };
      if (options.json) printJson(result);
      else
        console.log(
          `Updated ${result.changed.length} files. Backups: ${result.backup}. Run npm install, npm run check and npm run build before use.`,
        );
    });
}
