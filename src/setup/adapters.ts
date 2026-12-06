import { createHash } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import { join } from "node:path";
import { GENERATOR_VERSION } from "../domain/catalog.js";
import { ProjectError } from "../domain/errors.js";
import { ensureCache } from "./cache.js";
import { captureArtifact, storeArtifact } from "./artifacts.js";
import { compose, type Composition } from "./compose.js";
import { parsePlan, type SetupPlan, type SourceArtifact } from "./contracts.js";
import { importSources } from "./filesystem.js";
import { adapterFor } from "./registry.js";
import {
  installCreator,
  npmCommand,
  requirePhase,
  runNode,
  type RunnerOptions,
} from "./runner.js";

export async function materialize(
  input: SetupPlan,
  options: RunnerOptions = {},
): Promise<
  Composition & {
    artifact: SourceArtifact;
    artifactPath: string;
    staging?: string;
  }
> {
  const plan = parsePlan(input);
  if (plan.generatorVersion !== GENERATOR_VERSION)
    throw new ProjectError(
      "GENERATOR_VERSION_MISMATCH",
      "This plan requires a different generator version. Use that version or replay its captured artifact.",
    );
  adapterFor(plan.adapter, plan.profile.app);
  let composition: Composition;
  let staging: string | undefined;
  if (plan.adapter === "builtin") composition = compose(plan);
  else {
    const creator = plan.snapshot.creators.find(
      (c) => c.adapter === plan.adapter,
    )!;
    if (
      plan.adapter === "expo" &&
      (!/^expo-template-blank-typescript@\d+\.\d+\.\d+$/.test(
        creator.template,
      ) ||
        !creator.templateIntegrity)
    )
      throw new ProjectError(
        "TEMPLATE_NOT_PINNED",
        "Expo setup needs an exact template snapshot. Run catalog refresh or choose --setup builtin.",
      );
    const context = await installCreator(creator, options);
    staging = await mkdtemp(join(await ensureCache(options.cache), "source-"));
    await options.gates?.resource?.("source-staging", staging);
    const args = [context.entrypoint, plan.profile.name];
    if (plan.adapter === "vite")
      args.push("--template", "react-ts", "--no-interactive", "--no-immediate");
    else if (plan.adapter === "expo") {
      requirePhase(
        await npmCommand(
          "template-download",
          [
            "pack",
            creator.template,
            "--pack-destination",
            staging,
            "--ignore-scripts",
            "--json",
          ],
          context.root,
          options,
        ),
        staging,
      );
      const template = join(
        staging,
        creator.template.replace("@", "-") + ".tgz",
      );
      const data = await readFile(template);
      if (
        data.length > 16 * 1024 * 1024 ||
        `sha512-${createHash("sha512").update(data).digest("base64")}` !==
          creator.templateIntegrity
      )
        throw new ProjectError(
          "TEMPLATE_INTEGRITY",
          `Template integrity failed. Inspect ${staging}.`,
          1,
        );
      args.push(
        "--template",
        template,
        "--yes",
        "--no-install",
        "--no-agents-md",
      );
    } else if (plan.adapter === "next")
      args.push(
        "--ts",
        "--app",
        "--src-dir",
        "--no-tailwind",
        "--no-react-compiler",
        "--no-linter",
        "--import-alias",
        "@/*",
        "--use-npm",
        "--skip-install",
        "--disable-git",
        "--no-agents-md",
        "--yes",
      );
    else
      throw new ProjectError(
        "UNSUPPORTED_ADAPTER",
        "Adapter has no implemented creator invocation.",
      );
    requirePhase(await runNode("creator", args, staging, options), staging);
    const upstream = await importSources(join(staging, plan.profile.name));
    composition = compose(plan, upstream);
  }
  const artifact = captureArtifact(plan, composition.files);
  const artifactPath = await storeArtifact(
    artifact,
    composition.files,
    options.cache,
  );
  return {
    ...composition,
    artifact,
    artifactPath,
    ...(staging ? { staging } : {}),
  };
}
