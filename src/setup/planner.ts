import { GENERATOR_VERSION, type Catalog } from "../domain/catalog.js";
import { ProjectError } from "../domain/errors.js";
import { parseProfile, type Profile } from "../domain/profile.js";
import { recommend } from "../domain/recommend.js";
import { parsePack, type TemplatePack } from "../generator/pack.js";
import {
  parsePlan,
  parseSnapshot,
  planDigest,
  type AdapterId,
  type Runtime,
  type SetupPlan,
  type VersionSnapshot,
} from "./contracts.js";
import {
  adapterFor,
  LAYER_VERSION,
  requireRequiredAdapter,
  requireSsrForNext,
} from "./registry.js";
import { bundledSnapshot } from "./resolver.js";
import { currentRuntime } from "./runner.js";
import {
  analyzeIntent,
  parseRequirements,
  type FeatureId,
  type Requirements,
} from "../domain/intent.js";
import { canonicalJson, digest } from "../domain/json.js";
import {
  applyPolicies,
  parsePolicy,
  enforceAdapter,
  type TeamPolicy,
} from "../domain/policy.js";

/** A frozen snapshot must retain every policy pin. */
export function requireSnapshotPins(
  snapshot: Pick<VersionSnapshot, "catalog">,
  pins: Record<string, string>,
): void {
  for (const [key, version] of Object.entries(pins))
    if (snapshot.catalog.versions[key as keyof Catalog["versions"]] !== version)
      throw new ProjectError(
        "POLICY_SNAPSHOT_CONFLICT",
        `Frozen snapshot does not retain ${key}@${version}.`,
      );
}
/** A literal pack applies to exactly one recipe. */
export function requirePackMatches(
  pack: Pick<TemplatePack, "recipe"> | undefined,
  recipe: string,
): void {
  if (pack && pack.recipe !== recipe)
    throw new ProjectError(
      "PACK_RECIPE_MISMATCH",
      "Template pack must match the selected recipe.",
    );
}
export async function setupPlan(
  profile: Profile,
  catalog: Catalog,
  options: {
    adapter?: AdapterId;
    snapshot?: VersionSnapshot;
    pack?: TemplatePack;
    now?: Date;
    requirements?: Requirements;
    features?: FeatureId[];
    policies?: TeamPolicy[];
    /** Operation-scoped runtime identity; read fresh when omitted. */
    runtime?: Runtime;
  } = {},
): Promise<SetupPlan> {
  const policies = (options.policies ?? []).map(parsePolicy);
  const effective = applyPolicies(profile, catalog, policies);
  profile = effective.profile;
  catalog = effective.catalog;
  const snapshot = parseSnapshot(options.snapshot ?? bundledSnapshot(catalog));
  requireSnapshotPins(snapshot, effective.pins);
  const normalized = parseProfile(profile);
  const requirements =
    options.requirements ??
    (options.features?.length ? parseRequirements({}) : undefined);
  requireSsrForNext(options.adapter, requirements);
  const analysis = requirements
    ? analyzeIntent(
        normalized,
        snapshot.catalog,
        requirements,
        options.features ?? [],
      )
    : undefined;
  const rec =
    analysis?.recommendation ?? recommend(normalized, snapshot.catalog);
  const adapter = adapterFor(options.adapter ?? "builtin", profile.app);
  enforceAdapter(adapter.id, policies);
  requireRequiredAdapter(analysis?.adapter, adapter.id);
  if (
    analysis?.features.includes("auth") &&
    (!snapshot.extras?.["better-auth"] || !snapshot.extras?.auth)
  )
    throw new ProjectError(
      "AUTH_GROUP_UNAVAILABLE",
      "Auth needs a frozen Better Auth/auth CLI group. Resolve --channel fresh first.",
    );
  if (
    adapter.id === "next" &&
    (!snapshot.extras?.next ||
      snapshot.extras.next !== snapshot.extras["eslint-config-next"])
  )
    throw new ProjectError(
      "NEXT_GROUP_UNAVAILABLE",
      "Next.js needs a frozen matching Next/eslint group. Resolve --channel fresh first.",
    );
  const pack = options.pack ? parsePack(options.pack) : undefined;
  requirePackMatches(pack, rec.recipe);
  const plan: SetupPlan = {
    schemaVersion: 2,
    kind: "setup-plan",
    id: "0".repeat(64),
    createdAt: (options.now ?? new Date()).toISOString(),
    generatorVersion: GENERATOR_VERSION,
    state: "resolved",
    profile: normalized,
    snapshot,
    adapter: adapter.id,
    recipe: rec.recipe,
    runtime: options.runtime ?? (await currentRuntime()),
    layers: [
      { id: `upstream:${adapter.id}`, version: LAYER_VERSION },
      { id: `domain:${rec.recipe}`, version: LAYER_VERSION },
      ...(analysis?.features.map((id) => ({
        id: `feature:${id}`,
        version: LAYER_VERSION,
      })) ?? []),
      { id: `quality:${rec.qualityTier}`, version: LAYER_VERSION },
      ...(pack ? [{ id: "literal-pack", version: LAYER_VERSION }] : []),
    ],
    ...(pack ? { pack } : {}),
    ...(requirements ? { requirements, features: analysis!.features } : {}),
    ...(policies.length ? { policies } : {}),
    sideEffects: [
      "Reserve a new destination and publish source files exclusively",
      ...(adapter.creator
        ? [
            "Download/install the exact official creator in an owned temporary directory; its code executes",
            ...(adapter.id === "expo"
              ? ["Download the pinned Expo template"]
              : []),
          ]
        : []),
      "Application dependency installation is opt-in",
    ],
    preview: "prospective",
  };
  plan.id = planDigest(plan);
  return parsePlan(plan);
}
export function planRecommendation(
  plan: SetupPlan,
): ReturnType<typeof recommend> {
  if (!plan.requirements) return recommend(plan.profile, plan.snapshot.catalog);
  const analysis = analyzeIntent(
    plan.profile,
    plan.snapshot.catalog,
    plan.requirements,
    plan.features ?? [],
  );
  analysis.recommendation.considerations.push(...analysis.considerations);
  return analysis.recommendation;
}

export function planScope(plan: SetupPlan) {
  const rec = planRecommendation(plan);
  const { name: _name, ...profile } = plan.profile;
  void _name;
  return {
    adapter: plan.adapter,
    recipe: plan.recipe,
    storage: rec.storage,
    qualityTier: rec.qualityTier,
    app: plan.profile.app,
    inputs: digest(
      canonicalJson({
        generatorVersion: plan.generatorVersion,
        profile,
        requirements: plan.requirements ?? null,
        features: plan.features ?? [],
        policies: plan.policies ?? [],
        layers: plan.layers,
        pack: plan.pack ?? null,
      }),
    ),
  };
}
