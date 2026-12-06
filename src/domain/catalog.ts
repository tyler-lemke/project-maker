import { fileURLToPath } from "node:url";
import { z } from "zod";
import { ProjectError } from "./errors.js";
import { canonicalJson, digest, readJson } from "./json.js";
import { apps, profileSchema } from "./profile.js";

export const GENERATOR_VERSION = "0.2.0";
export const tierIds = [
  "prototype",
  "balanced",
  "production",
  "rigorous",
] as const;
export type QualityTier = (typeof tierIds)[number];
export const numericFields = [
  "dataGB",
  "users",
  "lifetimeMonths",
  "quality",
  "teamSize",
] as const;
const fields = ["app", ...numericFields, "hosting", "topology"] as const;
const safeText = z
  .string()
  .min(1)
  .max(1000)
  .refine(
    (s) =>
      !Array.from(s).some(
        (character) =>
          character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
      ),
    "Control characters are not allowed.",
  );
const versionKeys = [
  "typescript",
  "tsx",
  "vitest",
  "coverage",
  "eslint",
  "eslintJs",
  "typescriptEslint",
  "prettier",
  "nodeTypes",
  "reactTypes",
  "reactDomTypes",
  "react",
  "reactDom",
  "vite",
  "viteReact",
  "fastify",
  "pg",
  "expo",
  "reactNative",
  "reactNativeWeb",
  "expoFileSystem",
  "safeArea",
  "commander",
  "wxt",
  "valibot",
  "tauriCli",
  "tauriApi",
  "rust",
  "tauri",
  "tauriBuild",
  "serde",
  "serdeJson",
] as const;
const enumValues: Record<string, readonly string[]> = {
  app: apps,
  hosting: ["local", "managed", "aws"],
  topology: ["thin", "modular", "microservices"],
};

const conditionSchema = z
  .strictObject({
    field: z.enum(fields),
    op: z.enum(["eq", "gte", "lte", "in"]),
    value: z.union([
      z.number(),
      safeText,
      z
        .array(z.union([z.number(), safeText]))
        .min(1)
        .max(20),
    ]),
  })
  .superRefine((condition, ctx) => {
    const numeric = (numericFields as readonly string[]).includes(
      condition.field,
    );
    const values = Array.isArray(condition.value)
      ? condition.value
      : [condition.value];
    if ((condition.op === "in") !== Array.isArray(condition.value))
      ctx.addIssue({
        code: "custom",
        message: "Only in conditions use an array value.",
      });
    if (!numeric && (condition.op === "gte" || condition.op === "lte"))
      ctx.addIssue({
        code: "custom",
        message: "Ordered comparisons require numeric fields.",
      });
    if (
      values.some((v) =>
        numeric
          ? typeof v !== "number"
          : typeof v !== "string" || !enumValues[condition.field]?.includes(v),
      )
    )
      ctx.addIssue({
        code: "custom",
        message: `Invalid value for ${condition.field}.`,
      });
  });

const ruleSchema = z
  .strictObject({
    id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
    category: z.enum(["hosting", "topology", "storage"]),
    when: z.array(conditionSchema).max(10),
    value: z.enum([
      "local",
      "managed",
      "aws",
      "thin",
      "modular",
      "microservices",
      "sqlite",
      "postgres",
    ]),
    reason: safeText,
    source: z
      .string()
      .url()
      .max(1000)
      .refine((s) => {
        try {
          return new URL(s).protocol === "https:";
        } catch {
          return false;
        }
      }, "Documentation sources must be HTTPS URLs."),
  })
  .superRefine((rule, ctx) => {
    const allowed: Record<string, string[]> = {
      hosting: ["local", "managed", "aws"],
      topology: ["thin", "modular", "microservices"],
      storage: ["sqlite", "postgres"],
    };
    if (!allowed[rule.category]?.includes(rule.value))
      ctx.addIssue({
        code: "custom",
        message: `Unsupported ${rule.category} value.`,
      });
    if (
      rule.when.some(
        (c) =>
          (c.field === "topology" && rule.category !== "storage") ||
          (c.field === "hosting" && rule.category === "hosting"),
      )
    )
      ctx.addIssue({
        code: "custom",
        message: "Rules cannot read unresolved decision phases.",
      });
    if (rule.category === "topology" && rule.value === "microservices")
      ctx.addIssue({
        code: "custom",
        message:
          "Microservices require an explicit user choice; headcount and customer counts cannot establish independent ownership.",
      });
  });

export const catalogSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
    title: safeText,
    revision: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    description: safeText,
    defaultProfile: profileSchema,
    defaults: z.strictObject({
      hosting: z.enum(["local", "managed", "aws"]),
      topology: z.enum(["thin", "modular"]),
      storage: z.enum(["sqlite", "postgres"]),
    }),
    qualityTiers: z
      .array(
        z.strictObject({
          id: z.enum(tierIds),
          min: z.number().int().min(0).max(100),
        }),
      )
      .length(4),
    versions: z.record(
      z.enum(versionKeys),
      z.string().regex(/^\d+\.\d+\.\d+$/),
    ),
    rules: z.array(ruleSchema).max(100),
    presets: z
      .array(
        z.strictObject({
          id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
          title: safeText,
          description: safeText,
          profile: profileSchema.partial(),
        }),
      )
      .max(30),
  })
  .superRefine((catalog, ctx) => {
    for (const collection of [catalog.rules, catalog.presets]) {
      if (new Set(collection.map((r) => r.id)).size !== collection.length)
        ctx.addIssue({
          code: "custom",
          message: "Duplicate rule/preset identifiers.",
        });
    }
    if (
      catalog.qualityTiers.some(
        (tier, i) =>
          tier.id !== tierIds[i] ||
          (i === 0
            ? tier.min !== 0
            : tier.min <= (catalog.qualityTiers[i - 1]?.min ?? -1)),
      )
    )
      ctx.addIssue({
        code: "custom",
        message:
          "Quality tiers must be ordered prototype/balanced/production/rigorous with increasing minimums from zero.",
      });
    if (catalog.versions.vitest !== catalog.versions.coverage)
      ctx.addIssue({
        code: "custom",
        message:
          "Vitest and its coverage provider must have matching versions.",
      });
  });

export type Catalog = z.infer<typeof catalogSchema>;
export type Rule = Catalog["rules"][number];
export function parseCatalog(value: unknown): Catalog {
  const result = catalogSchema.safeParse(value);
  if (!result.success)
    throw new ProjectError(
      "INVALID_CATALOG",
      "Catalog is invalid.",
      2,
      result.error.issues,
    );
  return result.data;
}
export async function loadCatalog(path?: string): Promise<Catalog> {
  return parseCatalog(
    await readJson(
      path ??
        fileURLToPath(new URL("../../catalog/default.json", import.meta.url)),
    ),
  );
}
export function catalogDigest(catalog: Catalog): string {
  return digest(canonicalJson(catalog));
}
