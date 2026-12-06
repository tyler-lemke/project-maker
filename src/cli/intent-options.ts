import type { Command } from "commander";
import {
  assertPolicyCount,
  createDraft,
  validateFeatures,
  type Channel,
  type InputRef,
  type IntentDraft,
  type Provenance,
} from "../application/intent.js";
import { loadCatalog } from "../domain/catalog.js";
import type { Requirements } from "../domain/intent.js";
import { ProjectError } from "../domain/errors.js";
import { readJson, readJsonWithDigest } from "../domain/json.js";
import { parsePolicy, type TeamPolicy } from "../domain/policy.js";
import { parseNumber, type Profile } from "../domain/profile.js";
import { parsePack, type TemplatePack } from "../generator/pack.js";
import { parseSnapshot, type VersionSnapshot } from "../setup/contracts.js";
export function intentOptions(command: Command): Command {
  return command
    .option("--requirements <path>", "Import optional product/workload JSON")
    .option("--rendering <mode>", "spa or ssr")
    .option("--connectivity <mode>", "online or local-first")
    .option("--sharing <mode>", "device or shared")
    .option("--workload <type>", "interactive, read-heavy, write-heavy, batch")
    .option(
      "--concurrency <number>",
      "Expected simultaneous activity; independent of customer count",
    )
    .option("--budget <type>", "minimal or flexible")
    .option("--experience <type>", "beginner or experienced operating team")
    .option(
      "--reliability <type>",
      "standard or redundant; independent of tooling quality",
    )
    .option(
      "--features <ids>",
      "Comma-separated backend, auth, jobs, uploads; none clears selection",
    )
    .option(
      "--policy <paths...>",
      "Compose declarative local team policies in order",
    );
}
/**
 * Translate one Commander option bag into the first typed draft. This is the
 * only place the flag bag is read; later edits change the draft, not the flags.
 */
export async function draftFromOptions(
  options: Record<string, unknown>,
  name?: string,
): Promise<IntentDraft> {
  const catalogPath = options.catalog as string | undefined;
  const catalog = await loadCatalog(catalogPath);
  const provenance: Partial<Provenance> = { policies: [] };
  if (catalogPath)
    provenance.catalog = {
      path: catalogPath,
      sha256: (await readJsonWithDigest(catalogPath)).sha256,
      id: catalog.id,
    };
  const profile: Partial<Profile> = {};
  for (const key of ["app", "architecture", "cloud"] as const)
    if (options[key] !== undefined)
      Object.assign(profile, { [key]: options[key] });
  for (const [flag, key] of [
    ["dataGb", "dataGB"],
    ["users", "users"],
    ["lifetime", "lifetimeMonths"],
    ["quality", "quality"],
    ["teamSize", "teamSize"],
  ] as const)
    if (options[flag] !== undefined)
      Object.assign(profile, {
        [key]: parseNumber(String(options[flag]), key),
      });
  if (name !== undefined) profile.name = name;
  const explicitRequirements: Record<string, unknown> = {};
  for (const key of [
    "rendering",
    "connectivity",
    "sharing",
    "workload",
    "concurrency",
    "budget",
    "experience",
    "reliability",
  ])
    if (options[key] !== undefined)
      explicitRequirements[key] =
        key === "concurrency" ? Number(options[key]) : options[key];
  const features =
    options.features === undefined
      ? undefined
      : String(options.features) === "none"
        ? []
        : validateFeatures(
            String(options.features)
              .split(",")
              .map((s) => s.trim()),
          );
  const paths =
    options.policy === undefined
      ? []
      : Array.isArray(options.policy)
        ? options.policy.map(String)
        : [String(options.policy)];
  assertPolicyCount(paths.length);
  const policies: TeamPolicy[] = [];
  const policyRefs: InputRef[] = [];
  for (const path of paths) {
    const loaded = await readJsonWithDigest(path);
    const policy = parsePolicy(loaded.value);
    policies.push(policy);
    policyRefs.push({ path, sha256: loaded.sha256, id: policy.id });
  }
  const channel = options.channel ?? "verified";
  if (channel !== "verified" && channel !== "fresh")
    throw new ProjectError(
      "INVALID_CHANNEL",
      "Choose --channel verified or fresh.",
    );
  let requirementsFile: unknown;
  if (options.requirements) {
    const loaded = await readJsonWithDigest(String(options.requirements));
    requirementsFile = loaded.value;
    provenance.requirements = {
      path: String(options.requirements),
      sha256: loaded.sha256,
    };
  }
  let snapshot: VersionSnapshot | undefined;
  if (options.snapshot) {
    const loaded = await readJsonWithDigest(
      String(options.snapshot),
      8 * 1024 * 1024,
    );
    snapshot = parseSnapshot(loaded.value);
    provenance.snapshot = {
      path: String(options.snapshot),
      sha256: loaded.sha256,
      id: snapshot.id,
    };
  }
  let pack: TemplatePack | undefined;
  if (options.templatePack) {
    const loaded = await readJsonWithDigest(String(options.templatePack));
    pack = parsePack(loaded.value);
    provenance.pack = {
      path: String(options.templatePack),
      sha256: loaded.sha256,
    };
  }
  return createDraft({
    catalog,
    ...(options.preset !== undefined ? { preset: String(options.preset) } : {}),
    ...(options.profile
      ? { imported: await readJson(String(options.profile)) }
      : {}),
    ...(requirementsFile !== undefined
      ? { requirements: requirementsFile }
      : {}),
    profile,
    explicitRequirements: explicitRequirements as Partial<Requirements>,
    ...(features ? { features } : {}),
    policies,
    ...(options.setup ? { adapter: String(options.setup) } : {}),
    channel: channel as Channel,
    offline: Boolean(options.offline),
    ...(snapshot ? { snapshot } : {}),
    ...(pack ? { pack } : {}),
    execution: {
      install: Boolean(options.install),
      verify: Boolean(options.verify),
      ...(options.output ? { output: String(options.output) } : {}),
      ...(options.cache ? { cache: String(options.cache) } : {}),
      ...(options.npmCache ? { npmCache: String(options.npmCache) } : {}),
      ...(options.databaseEnv
        ? { databaseEnv: String(options.databaseEnv) }
        : {}),
    },
    provenance: { ...provenance, policies: policyRefs },
  });
}
