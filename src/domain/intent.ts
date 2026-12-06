import { z } from "zod";
import { ProjectError } from "./errors.js";
import type { Catalog } from "./catalog.js";
import { parseProfile, profileSchema, type Profile } from "./profile.js";
import { recommend } from "./recommend.js";

export const featureIds = ["backend", "auth", "jobs", "uploads"] as const;
export const requirementsSchema = z.strictObject({
  rendering: z.enum(["spa", "ssr"]).default("spa"),
  connectivity: z.enum(["online", "local-first"]).default("online"),
  sharing: z.enum(["device", "shared"]).default("device"),
  workload: z
    .enum(["interactive", "read-heavy", "write-heavy", "batch"])
    .default("interactive"),
  concurrency: z.number().int().min(1).max(1000000).default(10),
  budget: z.enum(["minimal", "flexible"]).default("minimal"),
  experience: z.enum(["beginner", "experienced"]).default("beginner"),
  reliability: z.enum(["standard", "redundant"]).default("standard"),
});
export type Requirements = z.infer<typeof requirementsSchema>;
export const intentSchema = z.strictObject({
  schemaVersion: z.literal(2),
  profile: profileSchema.partial().default({}),
  requirements: requirementsSchema.default(() => requirementsSchema.parse({})),
  features: z.array(z.enum(featureIds)).max(4).default([]),
});
export type FeatureId = (typeof featureIds)[number];
export function parseRequirements(input: unknown): Requirements {
  const result = requirementsSchema.safeParse(input);
  if (!result.success)
    throw new ProjectError(
      "INVALID_REQUIREMENTS",
      "Invalid workload/product requirements.",
      2,
      result.error.issues,
    );
  return result.data;
}
export function parseIntent(
  input: unknown,
  defaults?: Profile,
): {
  schemaVersion: 2;
  profile: Profile;
  requirements: Requirements;
  features: FeatureId[];
} {
  if (input && typeof input === "object" && "schemaVersion" in input) {
    const result = intentSchema.safeParse(input);
    if (!result.success)
      throw new ProjectError(
        "INVALID_INTENT",
        "Invalid version 2 project intent.",
        2,
        result.error.issues,
      );
    if (new Set(result.data.features).size !== result.data.features.length)
      throw new ProjectError(
        "DUPLICATE_FEATURE",
        "Feature selection must be unique.",
      );
    return {
      ...result.data,
      profile: parseProfile(result.data.profile, defaults),
    };
  }
  return {
    schemaVersion: 2,
    profile: parseProfile(input, defaults),
    requirements: parseRequirements({}),
    features: [],
  };
}
export function analyzeIntent(
  profile: Profile,
  catalog: Catalog,
  requirements: Requirements,
  selected: FeatureId[],
): {
  recommendation: ReturnType<typeof recommend>;
  adapter: "next" | undefined;
  features: FeatureId[];
  /** Features this analysis added because the selection or requirements need them. */
  implied: { id: FeatureId; reason: string }[];
  considerations: string[];
} {
  if (
    selected.some((f) => !(featureIds as readonly string[]).includes(f)) ||
    new Set(selected).size !== selected.length
  )
    throw new ProjectError(
      "INVALID_FEATURES",
      "Features must be supported and unique.",
    );
  const recommendation = recommend(profile, catalog);
  const features = new Set(selected);
  const implied: { id: FeatureId; reason: string }[] = [];
  const considerations: string[] = [];
  if (requirements.rendering === "ssr" && profile.app !== "web")
    throw new ProjectError(
      "SSR_APP_CONFLICT",
      "SSR requires --app web. Static/mobile/CLI recipes do not promise server rendering.",
    );
  if (
    requirements.rendering === "ssr" &&
    recommendation.topology === "microservices"
  )
    throw new ProjectError(
      "SSR_TOPOLOGY_CONFLICT",
      "The Next.js recipe supports thin/modular application boundaries; choose a separately operated services design explicitly.",
    );
  if (requirements.rendering === "ssr") {
    recommendation.recipe = "web-next";
    recommendation.stack = ["Next.js", "React", "TypeScript"];
    recommendation.decisions.push({
      category: "framework",
      value: "Next.js",
      ruleId: "product-ssr",
      reason:
        "Server rendering uses the Next.js App Router and Node API routes.",
      source: "https://nextjs.org/docs/app/api-reference/cli/create-next-app",
    });
    considerations.push(
      "Server rendering selects the supported Next.js App Router recipe and its official creator.",
    );
  }
  if (
    requirements.sharing === "shared" &&
    ["mobile", "static"].includes(profile.app)
  ) {
    if (!features.has("backend"))
      implied.push({
        id: "backend",
        reason:
          "Shared data needs a server; client apps get the backend module.",
      });
    features.add("backend");
  }
  if (features.has("backend") && !["mobile", "static"].includes(profile.app))
    throw new ProjectError(
      "BACKEND_APP_CONFLICT",
      "Web/API already include a backend. The backend feature is for mobile/static clients.",
    );
  if (
    ["auth", "jobs", "uploads"].some((f) => features.has(f as FeatureId)) &&
    !["web", "api"].includes(profile.app) &&
    !features.has("backend")
  )
    throw new ProjectError(
      "FEATURE_BACKEND_REQUIRED",
      "Auth, jobs and uploads need a server. Add --features backend for a client project.",
    );
  if (features.has("uploads")) {
    if (!features.has("auth"))
      implied.push({
        id: "auth",
        reason: "Uploads are owner-only, so they require auth.",
      });
    features.add("auth");
  }
  const modules = ["auth", "jobs", "uploads"].some((f) =>
    features.has(f as FeatureId),
  );
  if (modules && recommendation.topology === "microservices")
    throw new ProjectError(
      "FEATURE_TOPOLOGY_UNSUPPORTED",
      "Server modules support thin/modular ownership; services need per-service integration.",
    );
  if (features.has("auth") && profile.app === "mobile")
    throw new ProjectError(
      "NATIVE_AUTH_UNSUPPORTED",
      "Native authentication needs secure token/deep-link integration. The current auth module supports web/API/static-backend recipes.",
    );
  if (features.has("backend")) {
    const backend = recommend(
      parseProfile({
        ...profile,
        app: "api",
        architecture: "auto",
        cloud: "local",
      }),
      catalog,
    );
    if (backend.topology === "microservices")
      throw new ProjectError(
        "BACKEND_TOPOLOGY_UNSUPPORTED",
        "The client backend module currently supports a monolith; select a compatible policy.",
      );
    recommendation.storage = backend.storage;
    recommendation.localStorage = backend.localStorage;
    recommendation.stack.push("Fastify backend");
    recommendation.decisions = recommendation.decisions.filter(
      (d) => d.category !== "topology",
    );
    recommendation.decisions.push({
      category: "topology",
      value: "client+backend",
      ruleId: "shared-backend",
      reason:
        "The client talks to a separately runnable Fastify monolith that owns shared data.",
      source: "https://fastify.dev/",
    });
    considerations.push(
      "Shared data needs a separately hosted API and an exact public client origin in addition to client hosting.",
    );
    recommendation.decisions = recommendation.decisions.filter(
      (d) => d.category !== "storage",
    );
    recommendation.decisions.push(
      ...backend.decisions.filter((d) => d.category === "storage"),
    );
  }
  if (modules) {
    recommendation.storage = "postgres";
    recommendation.localStorage = "postgres";
    recommendation.decisions = recommendation.decisions.filter(
      (d) => d.category !== "storage",
    );
    recommendation.decisions.push({
      category: "storage",
      value: "postgres",
      ruleId: "feature-postgres",
      reason:
        "Selected server modules persist sessions/jobs/metadata in PostgreSQL, including local development.",
      source: "https://www.postgresql.org/docs/current/",
    });
    considerations.push(
      "Selected server modules require PostgreSQL and explicit migrations; the local helper starts only when requested.",
    );
  }
  if (
    requirements.connectivity === "local-first" &&
    requirements.sharing === "shared"
  )
    throw new ProjectError(
      "SYNC_UNSUPPORTED",
      "Offline shared synchronization needs conflict handling that this starter does not implement. Choose online sharing or device-local persistence.",
    );
  if (
    requirements.connectivity === "local-first" &&
    ["web", "api"].includes(profile.app)
  )
    throw new ProjectError(
      "OFFLINE_SERVER_UNSUPPORTED",
      "This server recipe requires connectivity. Device-local mobile/static recipes implement local persistence.",
    );
  if (requirements.workload === "batch")
    considerations.push(
      "Separate durable work from request handlers; select jobs for the implemented PostgreSQL-backed worker.",
    );
  if (requirements.concurrency >= 1000)
    considerations.push(
      "High simultaneous activity requires representative load tests, connection limits and indexes. It does not imply microservices.",
    );
  if (requirements.reliability === "redundant")
    considerations.push(
      "Redundancy requires a deployment plan with backups, recovery tests and multiple instances; the tooling slider does not provide availability guarantees.",
    );
  if (
    requirements.budget === "minimal" &&
    recommendation.topology === "microservices"
  )
    considerations.push(
      "Independent services add hosting and operating costs to this minimal-budget project.",
    );
  if (
    requirements.experience === "beginner" &&
    recommendation.topology === "microservices"
  )
    considerations.push(
      "Services require independent deployment and incident ownership. A modular monolith is a useful alternative for a new team.",
    );
  return {
    recommendation,
    adapter: requirements.rendering === "ssr" ? "next" : undefined,
    features: featureIds.filter((f) => features.has(f)),
    implied,
    considerations,
  };
}
