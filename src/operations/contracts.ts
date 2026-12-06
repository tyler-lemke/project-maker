import { z } from "zod";
import { runtimeSchema } from "../setup/contracts.js";
import { LIMITS } from "./limits.js";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const text = (max = 4000) => z.string().max(max);
export const runIdSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

/** Code-owned phase identities. Catalogs and packs cannot add one. */
export const phaseIds = [
  "creator-install",
  "template-download",
  "creator",
  "expo-compatibility",
  "install",
  "compatibility",
  "checks",
  "build",
  "http",
  "cli-runtime",
  "postgres",
  "package",
  "publication",
  "source-capture",
] as const;
export type PhaseId = (typeof phaseIds)[number];
export const phaseIdSchema = z.enum(phaseIds);
/** Fixed human labels for code-owned phases. */
export const phaseLabels: Record<PhaseId, string> = {
  "creator-install": "Install the exact official creator",
  "template-download": "Download the pinned template",
  creator: "Run the official creator",
  "expo-compatibility": "Check Expo dependency compatibility",
  install: "Install application dependencies",
  compatibility: "Check dependency compatibility",
  checks: "Run project checks",
  build: "Build the project",
  http: "Exercise the compiled runtime",
  "cli-runtime": "Exercise the compiled CLI",
  postgres: "Run live PostgreSQL feature tests",
  package: "Pack the project",
  publication: "Publish source files",
  "source-capture": "Capture the source artifact",
};
export const operationKinds = [
  "generate",
  "retry",
  "replay",
  "export",
  "upgrade",
] as const;
export type OperationKind = (typeof operationKinds)[number];
export const resourceRoles = [
  "creator-context",
  "source-staging",
  "npm-config",
] as const;

const header = {
  schemaVersion: z.literal(1),
  runId: runIdSchema,
  sequence: z.number().int().min(1).max(100_000_000),
  observedAt: z.iso.datetime(),
  planId: hash.optional(),
};
const event = <T extends string, S extends z.ZodRawShape>(type: T, shape: S) =>
  z.strictObject({ ...header, type: z.literal(type), ...shape });

export const stepStatus = z.strictObject({
  source: z.enum(["not-started", "published", "failed"]),
  install: z.enum(["not-requested", "not-started", "completed", "failed"]),
  verification: z.enum([
    "not-requested",
    "not-started",
    "passed",
    "failed",
    "incomplete",
  ]),
});
export type StepStatus = z.infer<typeof stepStatus>;

export const operationEventSchema = z.discriminatedUnion("type", [
  event("operation.started", {
    kind: z.enum(operationKinds),
    runtime: runtimeSchema,
    install: z.boolean().optional(),
    verify: z.boolean().optional(),
  }),
  event("phase.started", { phaseId: phaseIdSchema, label: text(200) }),
  event("phase.output", {
    phaseId: phaseIdSchema,
    stream: z.enum(["stdout", "stderr"]),
    text: text(LIMITS.lineBytes + 256),
  }),
  event("phase.finished", {
    phaseId: phaseIdSchema,
    outcome: z.enum(["passed", "failed", "cancelled", "timeout"]),
    exitCode: z.number().int().nullable(),
    durationMs: z.number().min(0),
    shutdown: z.literal("uncertain").optional(),
  }),
  event("resource.allocated", {
    role: z.enum(resourceRoles),
    path: text(4096),
  }),
  event("source.published", {
    target: text(4096),
    artifactId: hash,
    manifestDigest: hash,
  }),
  event("lock.captured", { installedArtifactId: hash, lockDigest: hash }),
  event("operation.cancelling", {
    origin: z.enum(["user", "signal", "timeout", "journal"]),
    status: z.enum(["requested", "forced"]),
  }),
  event("operation.finished", {
    status: stepStatus,
    resultDigest: hash.optional(),
    cancelled: z.boolean(),
  }),
  event("operation.warning", {
    code: z.enum([
      "output-truncated",
      "line-dropped",
      "observer-failed",
      "log-write-failed",
      "event-budget",
    ]),
    detail: text(500),
  }),
  // Completion events for operations implemented by later tasks.
  event("artifact.exported", { destination: text(4096), artifactId: hash }),
  event("artifact.replayed", { target: text(4096), artifactId: hash }),
  event("upgrade.finished", {
    reviewId: hash,
    outcome: z.enum(["applied", "partial", "failed"]),
  }),
]);
export type OperationEvent = z.infer<typeof operationEventSchema>;
/** An event before the journal assigns its header. */
export type EventBody = DistributiveOmit<
  OperationEvent,
  "schemaVersion" | "runId" | "sequence" | "observedAt" | "planId"
>;
type DistributiveOmit<T, K extends keyof never> = T extends unknown
  ? Omit<T, K>
  : never;
/** Events that must always be persisted, even when the budget is nearly spent. */
export const structuralTypes: ReadonlySet<string> = new Set([
  "operation.started",
  "phase.started",
  "phase.finished",
  "resource.allocated",
  "source.published",
  "lock.captured",
  "operation.cancelling",
  "operation.finished",
  "artifact.exported",
  "artifact.replayed",
  "upgrade.finished",
]);

const intentBase = {
  schemaVersion: z.literal(1),
  kind: z.literal("operation-intent"),
  runId: runIdSchema,
  createdAt: z.iso.datetime(),
};
const reference = z.strictObject({
  path: text(4096),
  sha256: hash,
  size: z.number().int().min(0).optional(),
  identity: text(100).optional(),
});
export const operationIntentSchema = z.discriminatedUnion("variant", [
  z.strictObject({
    ...intentBase,
    variant: z.literal("generate"),
    planId: hash,
    recipe: text(100),
    adapter: z.enum(["builtin", "vite", "expo", "next"]),
    target: z.strictObject({ parent: text(4096), name: text(64) }),
    install: z.boolean(),
    verify: z.boolean(),
    offline: z.boolean(),
    cache: text(4096),
    npmCache: text(4096).optional(),
    npm: z.strictObject({
      path: text(4096),
      version: text(40),
      /** Present when the identity was fingerprinted for a reviewed run. */
      entrypointSha256: hash.optional(),
    }),
    runtime: runtimeSchema,
    /** Path and content digest only; parsed values are never stored. */
    verificationEnv: reference.optional(),
  }),
  z.strictObject({
    ...intentBase,
    variant: z.literal("retry"),
    originalRunId: runIdSchema,
    target: text(4096),
    artifactId: hash,
    install: z.boolean(),
    verify: z.boolean(),
  }),
  z.strictObject({
    ...intentBase,
    variant: z.literal("replay"),
    artifactId: hash,
    destination: text(4096),
  }),
  z.strictObject({
    ...intentBase,
    variant: z.literal("export"),
    artifactId: hash,
    destination: text(4096),
  }),
  z.strictObject({
    ...intentBase,
    variant: z.literal("upgrade"),
    /** Preview-free audit projection: identities, choices, paths and hashes only. */
    audit: z.strictObject({
      reviewId: hash,
      project: text(4096),
      baseArtifactId: hash,
      targetArtifactId: hash,
      stateDigest: hash.optional(),
      keepLocal: z.array(text(240)).max(1000),
      actions: z
        .array(
          z.strictObject({
            path: text(240),
            action: text(40),
            before: hash.optional(),
            after: hash.optional(),
          }),
        )
        .max(5000),
    }),
  }),
]);
export type OperationIntent = z.infer<typeof operationIntentSchema>;

export const retainedResource = z.strictObject({
  role: z.enum([
    ...resourceRoles,
    "project",
    "foreign-leftover",
    "upgrade-backup",
  ]),
  path: text(4096),
});
export const operationResultSchema = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal("operation-result"),
  variant: z.enum(operationKinds),
  runId: runIdSchema,
  planId: hash.optional(),
  finishedAt: z.iso.datetime(),
  cancelled: z.boolean(),
  status: stepStatus,
  project: text(4096).optional(),
  sourceArtifactId: hash.optional(),
  installedArtifactId: hash.optional(),
  evidence: z.strictObject({ path: text(4096), sha256: hash }).optional(),
  retained: z.array(retainedResource).max(100),
  error: z
    .strictObject({
      code: text(100),
      message: text(4000),
    })
    .optional(),
  warnings: z.array(text(500)).max(20),
});
export type OperationResult = z.infer<typeof operationResultSchema>;
