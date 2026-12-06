import { z } from "zod";
import { catalogSchema } from "../domain/catalog.js";
import { ProjectError } from "../domain/errors.js";
import { canonicalJson, digest } from "../domain/json.js";
import { apps, profileSchema } from "../domain/profile.js";
import { packSchema, validatePaths } from "../generator/pack.js";
import {
  analyzeIntent,
  featureIds,
  requirementsSchema,
} from "../domain/intent.js";
import { policySchema } from "../domain/policy.js";

export const adapterIds = ["builtin", "vite", "expo", "next"] as const;
export const hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const exactVersion = z.string().regex(/^\d+\.\d+\.\d+$/);
const text = z
  .string()
  .min(1)
  .max(1000)
  .refine(
    (s) =>
      !Array.from(s).some(
        (c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127,
      ),
    "Control characters are not allowed",
  );
export const artifactLimits = {
  files: 5000,
  fileBytes: 16 * 1024 * 1024,
  totalBytes: 128 * 1024 * 1024,
} as const;
export const runtimeSchema = z.strictObject({
  node: exactVersion,
  npm: exactVersion,
  platform: text,
  arch: text,
});
export const creatorSchema = z.strictObject({
  adapter: z.enum(["vite", "expo", "next"]),
  package: z.enum(["create-vite", "create-expo-app", "create-next-app"]),
  version: exactVersion,
  integrity: z.string().regex(/^sha512-[A-Za-z0-9+/]+={0,2}$/),
  entrypoint: text,
  template: text,
  templateIntegrity: z
    .string()
    .regex(/^sha512-[A-Za-z0-9+/]+={0,2}$/)
    .optional(),
  engines: z.record(z.string(), text).default({}),
});
export const packageMetadataSchema = z.strictObject({
  name: text,
  version: exactVersion,
  integrity: z.string().max(1000).optional(),
  engines: z.record(z.string(), text).default({}),
  peers: z.record(z.string(), text).default({}),
  deprecated: z.string().max(1000).optional(),
});
export const evidenceStages = [
  "creator",
  "source",
  "install",
  "compatibility",
  "checks",
  "build",
  "http",
  "browser",
  "postgres",
  "native",
  "replay",
  "package",
] as const;
export const evidenceSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    kind: z.literal("setup-evidence"),
    planId: hashSchema,
    snapshotId: hashSchema,
    artifactId: hashSchema,
    lockDigest: hashSchema.optional(),
    suite: text,
    runtime: runtimeSchema,
    checkedAt: z.iso.datetime(),
    scope: z
      .strictObject({
        adapter: z.enum(adapterIds),
        recipe: text,
        storage: text,
        qualityTier: text,
        app: z.enum(apps),
        inputs: hashSchema,
      })
      .optional(),
    results: z
      .array(
        z.strictObject({
          stage: z.enum(evidenceStages),
          status: z.enum(["passed", "failed", "unavailable", "omitted"]),
          detail: z.string().max(4000),
          durationMs: z.number().min(0),
          exitCode: z.number().int().nullable(),
        }),
      )
      .max(32),
  })
  .superRefine((value, ctx) => {
    if (
      new Set(value.results.map((r) => r.stage)).size !== value.results.length
    )
      ctx.addIssue({ code: "custom", message: "Duplicate evidence stage" });
    if (value.results.some((r) => r.status === "passed" && r.exitCode !== 0))
      ctx.addIssue({
        code: "custom",
        message: "Passed stages require exit code zero",
      });
  });
export const snapshotSchema = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal("version-snapshot"),
  id: hashSchema,
  checkedAt: z.iso.datetime(),
  source: z.enum(["bundled", "registry", "cache"]),
  catalog: catalogSchema,
  creators: z.array(creatorSchema).max(3),
  packages: z.array(packageMetadataSchema).max(100),
  verification: z.enum(["unverified", "verified"]),
  evidence: evidenceSchema.optional(),
  sdk: z
    .strictObject({
      version: exactVersion,
      integrity: z.string().max(1000),
      pins: z.record(z.string(), z.string().max(200)),
    })
    .optional(),
  extras: z
    .partialRecord(
      z.enum(["next", "eslint-config-next", "better-auth", "auth"]),
      exactVersion,
    )
    .optional(),
});
export const planSchema = z.strictObject({
  schemaVersion: z.literal(2),
  kind: z.literal("setup-plan"),
  id: hashSchema,
  createdAt: z.iso.datetime(),
  generatorVersion: exactVersion,
  state: z.literal("resolved"),
  profile: profileSchema,
  snapshot: snapshotSchema,
  adapter: z.enum(adapterIds),
  recipe: text,
  runtime: runtimeSchema,
  layers: z.array(z.strictObject({ id: text, version: exactVersion })).max(30),
  pack: packSchema.optional(),
  sideEffects: z.array(text).max(20),
  preview: z.literal("prospective"),
  requirements: requirementsSchema.optional(),
  features: z.array(z.enum(featureIds)).max(4).optional(),
  policies: z.array(policySchema).max(10).optional(),
});
export const artifactSchema = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal("source-artifact"),
  id: hashSchema,
  plan: planSchema,
  files: z
    .array(
      z.strictObject({
        path: z.string().min(1).max(240),
        bytes: z.number().int().min(0).max(artifactLimits.fileBytes),
        sha256: hashSchema,
        executable: z.boolean(),
      }),
    )
    .max(artifactLimits.files),
  lockDigest: hashSchema.optional(),
});
export type Creator = z.infer<typeof creatorSchema>;
export type Runtime = z.infer<typeof runtimeSchema>;
export type VersionSnapshot = z.infer<typeof snapshotSchema>;
export type SetupPlan = z.infer<typeof planSchema>;
export type SourceArtifact = z.infer<typeof artifactSchema>;
export type SetupEvidence = z.infer<typeof evidenceSchema>;
export type AdapterId = (typeof adapterIds)[number];

function identity(value: object, excluded: string[]): string {
  const input: Record<string, unknown> = { ...value };
  for (const key of excluded) delete input[key];
  return digest(canonicalJson(input));
}

/** Identity ignores wall-clock creation time, but includes every frozen input. */
export function planDigest(plan: Omit<SetupPlan, "id"> | SetupPlan): string {
  return identity(plan, ["id", "createdAt"]);
}
export function snapshotDigest(
  snapshot:
    Omit<VersionSnapshot, "id" | "evidence" | "verification"> | VersionSnapshot,
): string {
  return identity(snapshot, ["id", "evidence", "verification"]);
}
export function artifactDigest(
  artifact: Omit<SourceArtifact, "id"> | SourceArtifact,
): string {
  return identity(artifact, ["id"]);
}
export function parseSnapshot(input: unknown): VersionSnapshot {
  const parsed = snapshotSchema.safeParse(input);
  if (!parsed.success)
    throw new ProjectError(
      "INVALID_SNAPSHOT",
      "Invalid version snapshot.",
      2,
      parsed.error.issues,
    );
  if (parsed.data.id !== snapshotDigest(parsed.data))
    throw new ProjectError(
      "SNAPSHOT_MISMATCH",
      "Version snapshot digest does not match its contents.",
    );
  if (
    parsed.data.verification === "verified" &&
    (!parsed.data.evidence ||
      parsed.data.evidence.snapshotId !== parsed.data.id)
  )
    throw new ProjectError(
      "MISSING_EVIDENCE",
      "Verified snapshots require matching setup evidence.",
    );
  if (parsed.data.verification === "verified") {
    const evidence = parsed.data.evidence!;
    const required = [
      "source",
      "install",
      "compatibility",
      "checks",
      "build",
      "replay",
      "package",
      ...(evidence.scope?.adapter !== "builtin" ? ["creator"] : []),
      ...(["web", "api"].includes(evidence.scope?.app ?? "") ? ["http"] : []),
      ...(["web", "static", "mobile"].includes(evidence.scope?.app ?? "")
        ? ["browser"]
        : []),
      ...(evidence.scope?.storage === "postgres" ? ["postgres"] : []),
    ];
    if (
      !evidence.scope ||
      !evidence.lockDigest ||
      required.some(
        (stage) =>
          !evidence.results.some(
            (r) => r.stage === stage && r.status === "passed",
          ),
      )
    )
      throw new ProjectError(
        "INCOMPLETE_EVIDENCE",
        "Verified snapshots need all required checks for an explicit recipe/runtime scope.",
      );
  }
  return parsed.data;
}
export function parsePlan(input: unknown): SetupPlan {
  const parsed = planSchema.safeParse(input);
  if (!parsed.success)
    throw new ProjectError(
      "INVALID_PLAN",
      "Invalid setup plan.",
      2,
      parsed.error.issues,
    );
  parseSnapshot(parsed.data.snapshot);
  if (parsed.data.id !== planDigest(parsed.data))
    throw new ProjectError(
      "PLAN_MISMATCH",
      "Setup plan digest does not match its frozen inputs.",
    );
  if (parsed.data.requirements) {
    const analysis = analyzeIntent(
      parsed.data.profile,
      parsed.data.snapshot.catalog,
      parsed.data.requirements,
      parsed.data.features ?? [],
    );
    if (
      analysis.recommendation.recipe !== parsed.data.recipe ||
      (analysis.adapter && analysis.adapter !== parsed.data.adapter) ||
      canonicalJson(analysis.features) !==
        canonicalJson(parsed.data.features ?? [])
    )
      throw new ProjectError(
        "PLAN_CAPABILITY_MISMATCH",
        "Plan requirements/features do not match their implemented recipe and dependencies.",
      );
  }
  const expected = {
    vite: "create-vite",
    expo: "create-expo-app",
    next: "create-next-app",
  };
  if (parsed.data.adapter !== "builtin") {
    const creator = parsed.data.snapshot.creators.find(
      (c) => c.adapter === parsed.data.adapter,
    );
    if (!creator || creator.package !== expected[parsed.data.adapter])
      throw new ProjectError(
        "CREATOR_MISMATCH",
        "The plan needs the exact supported creator identity.",
      );
  }
  return parsed.data;
}
export function parseArtifact(input: unknown): SourceArtifact {
  const parsed = artifactSchema.safeParse(input);
  if (!parsed.success)
    throw new ProjectError(
      "INVALID_ARTIFACT",
      "Invalid source artifact.",
      2,
      parsed.error.issues,
    );
  parsePlan(parsed.data.plan);
  validatePaths(
    parsed.data.files.map((f) => f.path),
    false,
    artifactLimits.files,
  );
  if (parsed.data.id !== artifactDigest(parsed.data))
    throw new ProjectError(
      "ARTIFACT_MISMATCH",
      "Source artifact digest does not match its contents.",
    );
  if (
    parsed.data.files.reduce((total, f) => total + f.bytes, 0) >
    artifactLimits.totalBytes
  )
    throw new ProjectError(
      "ARTIFACT_TOO_LARGE",
      "Source artifact exceeds 128 MiB.",
    );
  return parsed.data;
}
