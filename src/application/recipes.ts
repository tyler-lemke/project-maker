import type { Catalog } from "../domain/catalog.js";
import { ProjectError } from "../domain/errors.js";
import {
  analyzeIntent,
  parseRequirements,
  featureIds,
  type FeatureId,
} from "../domain/intent.js";
import { parseProfile, type Profile } from "../domain/profile.js";
import type { VersionSnapshot } from "../setup/contracts.js";
import { adapters, type Adapter } from "../setup/registry.js";
import { unobservedStages } from "../setup/verify.js";
import { featureRegistry } from "../templates/features.js";
import { describeEvidence, type EvidencePresentation } from "./evidence.js";
import { knownFailure } from "./failures.js";

/** Presentation over the code registries; it supplies no generator or command. */
const recipeTable = {
  "web-thin": { app: "web", architecture: "thin" },
  "web-modular": { app: "web", architecture: "modular" },
  "web-services": { app: "web", architecture: "microservices" },
  "api-thin": { app: "api", architecture: "thin" },
  "api-modular": { app: "api", architecture: "modular" },
  "api-services": { app: "api", architecture: "microservices" },
  "static-react": { app: "static", architecture: "auto" },
  "mobile-expo": { app: "mobile", architecture: "auto" },
  "cli-typescript": { app: "cli", architecture: "auto" },
  "extension-wxt": { app: "extension", architecture: "auto" },
  "desktop-tauri": { app: "desktop", architecture: "auto" },
  "web-next": { app: "web", architecture: "thin", rendering: "ssr" },
} as const satisfies Record<
  string,
  {
    app: Profile["app"];
    architecture: Profile["architecture"];
    rendering?: "ssr";
  }
>;
export type RecipeId = keyof typeof recipeTable;
export const recipeIds = Object.keys(recipeTable) as RecipeId[];

export const recipeLimitations = [
  "Native auth and offline shared synchronization are rejected",
  "Server modules support thin/modular layouts",
  "Next.js and auth require a fresh frozen package group",
  "No recommendation is a capacity guarantee",
] as const;

/** The existing `recipes list --json` result, unchanged in shape. */
export function recipeCatalog(snapshot?: VersionSnapshot) {
  return {
    recipes: [...recipeIds],
    adapters: adapters.map((a) => ({
      ...a,
      verification:
        snapshot?.evidence?.scope?.adapter === a.id
          ? {
              scope: snapshot.evidence.scope,
              testedAt: snapshot.evidence.checkedAt,
            }
          : "No promoted evidence for this runtime/policy",
    })),
    features: featureRegistry,
    limitations: [...recipeLimitations],
  };
}

export interface RecipeDetail {
  schemaVersion: 1;
  kind: "recipe-detail";
  id: RecipeId;
  app: Profile["app"];
  architecture: Profile["architecture"];
  rendering: "spa" | "ssr";
  adapters: {
    id: Adapter["id"];
    title: string;
    creator?: { package: string; range: string };
  }[];
  features: {
    id: FeatureId;
    description: string;
    requires: readonly string[];
    supported: boolean;
    /** The existing analysis failure when this recipe cannot take the feature. */
    reason?: string;
  }[];
  limitations: string[];
  /** Stages that stay unavailable for this application type even when verified. */
  verificationLimits: {
    stage: string;
    status: "unavailable" | "omitted";
    detail: string;
  }[];
  notes: string[];
  evidence: EvidencePresentation;
}

export function describeRecipe(
  id: string,
  catalog: Catalog,
  snapshot?: VersionSnapshot,
): RecipeDetail {
  if (!Object.hasOwn(recipeTable, id))
    throw new ProjectError(
      "UNKNOWN_RECIPE",
      `Unknown recipe. Choose ${recipeIds.join(", ")}.`,
    );
  const recipe = recipeTable[id as RecipeId];
  const rendering = "rendering" in recipe ? recipe.rendering : "spa";
  const profile = parseProfile(
    { app: recipe.app, architecture: recipe.architecture },
    catalog.defaultProfile,
  );
  const requirements = parseRequirements({ rendering });
  return {
    schemaVersion: 1,
    kind: "recipe-detail",
    id: id as RecipeId,
    app: recipe.app,
    architecture: recipe.architecture,
    rendering,
    adapters: adapters
      .filter(
        (a) =>
          a.apps.includes(recipe.app) &&
          (a.id === "next") === (id === "web-next"),
      )
      .map((a) => ({
        id: a.id,
        title: a.title,
        ...(a.creator
          ? { creator: { package: a.creator.package, range: a.creator.range } }
          : {}),
      })),
    features: featureIds.map((feature) => {
      const failure = knownFailure(() =>
        analyzeIntent(profile, catalog, requirements, [feature]),
      );
      const entry = featureRegistry.find((f) => f.id === feature)!;
      return {
        id: feature,
        description: entry.description,
        requires: entry.requires,
        supported: !failure,
        ...(failure ? { reason: failure.message } : {}),
      };
    }),
    limitations: [...recipeLimitations],
    verificationLimits: unobservedStages({
      app: recipe.app,
      storage: "unknown",
    })
      .filter((s) => s.stage !== "postgres")
      .map((s) => ({ stage: s.stage, status: s.status, detail: s.detail })),
    notes: [
      "PostgreSQL evidence applies only when the project uses PostgreSQL storage.",
      "Evidence is scoped to one recipe, adapter, feature set, policy set and runtime; it does not transfer.",
    ],
    evidence: describeEvidence(snapshot, id),
  };
}
