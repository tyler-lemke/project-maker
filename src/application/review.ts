import { lstat, open, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { ProjectError } from "../domain/errors.js";
import { canonicalJson, digest } from "../domain/json.js";
import {
  loadVerificationEnv,
  type VerificationEnv,
} from "../operations/verification-env.js";
import { cacheDirectory } from "../setup/cache.js";
import {
  parsePlan,
  runtimeSchema,
  type SetupPlan,
} from "../setup/contracts.js";
import {
  fingerprintNpm,
  npmIdentity,
  runtimeOf,
  type NpmFingerprint,
  type NpmIdentity,
} from "../setup/runner.js";
import { executionProblem } from "./guidance.js";
import {
  effectiveExecution,
  type ExecutionSettings,
  type IntentDraft,
} from "./intent.js";
import {
  planFromDraft,
  type PlanResult,
  type PlanSettings,
} from "./planning.js";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const text = z.string().min(1).max(4096);
/**
 * What a person reviewed, bound to one frozen plan. It records the execution
 * choices and the checked tool identity, never environment values, and has its
 * own digest so any change is detectable.
 */
export const executionReviewSchema = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal("execution-review"),
  id: hash,
  createdAt: z.iso.datetime(),
  planId: hash,
  operation: z.literal("generate"),
  target: z.strictObject({ parent: text, name: z.string().min(1).max(64) }),
  cache: text,
  npmCache: text.optional(),
  /** Effective choices: verify implies install. */
  install: z.boolean(),
  verify: z.boolean(),
  offline: z.boolean(),
  verificationEnv: z
    .strictObject({
      path: text,
      sha256: hash,
      size: z.number().int().min(0),
      identity: z.string().max(100),
    })
    .optional(),
  npm: z.strictObject({
    path: text,
    version: z.string().max(40),
    entrypointSha256: hash,
  }),
  runtime: runtimeSchema,
});
export type ExecutionReview = z.infer<typeof executionReviewSchema>;

/** Identity of a review: every field except its creation time and its own id. */
export function reviewDigest(
  review: Omit<ExecutionReview, "id"> | ExecutionReview,
): string {
  const body: Record<string, unknown> = { ...review };
  delete body.id;
  delete body.createdAt;
  return digest(canonicalJson(body));
}
export function parseReview(input: unknown): ExecutionReview {
  const parsed = executionReviewSchema.safeParse(input);
  if (!parsed.success)
    throw new ProjectError(
      "REVIEW_INVALID",
      "The execution review is invalid.",
      1,
    );
  if (parsed.data.id !== reviewDigest(parsed.data))
    throw new ProjectError(
      "REVIEW_INVALID",
      "The execution review digest does not match its contents.",
      1,
    );
  return parsed.data;
}

const deepFreeze = <T>(value: T): T => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
};

/** An immutable plan together with the review of how it will run. */
export interface ResolvedReview {
  readonly plan: SetupPlan;
  readonly review: ExecutionReview;
  /** How the snapshot was obtained; informational and not part of identity. */
  readonly resolution: {
    readonly snapshot: PlanResult["snapshot"];
    readonly scopeFallback: PlanResult["scopeFallback"];
  };
}

export interface ResolveSettings extends Omit<PlanSettings, "cache"> {
  /** Called with short progress lines (package names being resolved). */
  onProgress?: (message: string) => void;
}

const canonicalPath = (path: string | undefined): string | undefined =>
  path === undefined ? undefined : resolve(path);

async function targetOf(
  settings: Pick<ExecutionSettings, "output">,
  name: string,
): Promise<{ parent: string; target: string }> {
  const parent = await realpath(resolve(settings.output ?? ".")).catch(() => {
    throw new ProjectError("INVALID_OUTPUT", "Output parent must exist.");
  });
  const target = join(parent, name);
  if (await lstat(target).catch(() => undefined))
    throw new ProjectError(
      "TARGET_EXISTS",
      `Destination already exists: ${target}. Existing files are preserved.`,
    );
  return { parent, target };
}
async function referenceOf(path: string): Promise<VerificationEnv> {
  // Canonicalize first so the review binds the real file, not a link.
  const real = await realpath(path).catch(() => {
    throw new ProjectError(
      "INVALID_DATABASE_ENV",
      "Cannot read the verification environment file.",
    );
  });
  return loadVerificationEnv(real);
}

/**
 * Resolve a draft into an immutable plan and the review that binds how it
 * will run. This performs only the selected metadata and cache work and
 * read-only runtime probes. It never invokes a creator, installs application
 * dependencies or publishes source.
 */
export async function resolveReview(
  draft: IntentDraft,
  settings: ResolveSettings = {},
): Promise<ResolvedReview> {
  const problem = executionProblem(draft);
  if (problem) throw new ProjectError("INVALID_EXECUTION", problem);
  const execution = effectiveExecution(draft.execution);
  // The verification file is loaded and frozen before the review is shown.
  const env =
    execution.verify && draft.execution.databaseEnv
      ? await referenceOf(draft.execution.databaseEnv)
      : undefined;
  if (settings.signal?.aborted)
    throw new ProjectError("CANCELLED", "Resolution cancelled.", 130);
  const result = await planFromDraft(draft, {
    ...settings,
    ...(draft.execution.cache ? { cache: draft.execution.cache } : {}),
  });
  const { plan } = result;
  const { parent } = await targetOf(draft.execution, plan.profile.name);
  // One checked identity for this operation, read after the plan was made.
  const npm = await fingerprintNpm((await npmIdentity()) as NpmIdentity);
  const runtime = runtimeOf(npm);
  if (JSON.stringify(runtime) !== JSON.stringify(plan.runtime))
    throw new ProjectError(
      "RUNTIME_CHANGED",
      "The Node/npm runtime changed while resolving. Resolve again.",
      1,
    );
  if (settings.signal?.aborted)
    throw new ProjectError("CANCELLED", "Resolution cancelled.", 130);
  const body = {
    schemaVersion: 1 as const,
    kind: "execution-review" as const,
    planId: plan.id,
    operation: "generate" as const,
    target: { parent, name: plan.profile.name },
    cache: cacheDirectory(draft.execution.cache),
    ...(draft.execution.npmCache
      ? { npmCache: canonicalPath(draft.execution.npmCache)! }
      : {}),
    install: execution.install,
    verify: execution.verify,
    offline: draft.offline,
    ...(env ? { verificationEnv: env.reference } : {}),
    npm: {
      path: npm.path,
      version: npm.version,
      entrypointSha256: npm.entrypointSha256,
    },
    runtime,
  };
  const review: ExecutionReview = {
    ...body,
    id: reviewDigest(body as ExecutionReview),
    createdAt: new Date().toISOString(),
  };
  return deepFreeze({
    plan: structuredClone(plan),
    review: executionReviewSchema.parse(review),
    resolution: {
      snapshot: result.snapshot,
      scopeFallback: result.scopeFallback,
    },
  });
}

export interface CheckedReview {
  npm: NpmFingerprint;
  /** Transient values of the reviewed verification file, if verification was reviewed. */
  verificationEnv?: VerificationEnv;
}
/**
 * Validate a review against the plan and the settings about to run, and
 * against the world as it is now. Called before any mutation; any difference
 * is an error that requires a new displayed review, never a silent update.
 */
export async function assertReviewCurrent(
  review: ExecutionReview,
  plan: SetupPlan,
  settings: {
    output?: string;
    cache?: string;
    npmCache?: string;
    install?: boolean;
    verify?: boolean;
    offline?: boolean;
    databaseEnv?: string;
  },
): Promise<CheckedReview> {
  const reviewed = parseReview(review);
  if (reviewed.planId !== plan.id)
    throw new ProjectError(
      "REVIEW_CHANGED",
      "The reviewed plan is not the plan being applied.",
      1,
    );
  const install = Boolean(settings.install || settings.verify);
  const verify = Boolean(settings.verify);
  const changed: string[] = [];
  if (reviewed.install !== install) changed.push("install");
  if (reviewed.verify !== verify) changed.push("verify");
  if (reviewed.offline !== Boolean(settings.offline)) changed.push("offline");
  if (reviewed.cache !== cacheDirectory(settings.cache)) changed.push("cache");
  if (reviewed.npmCache !== canonicalPath(settings.npmCache))
    changed.push("npm cache");
  if (reviewed.target.name !== plan.profile.name) changed.push("name");
  const { parent } = await targetOf(settings, plan.profile.name);
  if (reviewed.target.parent !== parent) changed.push("output folder");
  if (verify) {
    // A reviewed verification run froze its file reference; it must be the same file.
    if (Boolean(reviewed.verificationEnv) !== Boolean(settings.databaseEnv))
      changed.push("verification file");
    else if (reviewed.verificationEnv && settings.databaseEnv) {
      const real = await realpath(settings.databaseEnv).catch(
        () => settings.databaseEnv,
      );
      if (reviewed.verificationEnv.path !== real)
        changed.push("verification file");
    }
  }
  if (changed.length)
    throw new ProjectError(
      "REVIEW_CHANGED",
      `These changed since review: ${changed.join(", ")}. Review again.`,
      1,
    );
  const npm = await fingerprintNpm(await npmIdentity());
  const now = runtimeOf(npm);
  if (
    npm.path !== reviewed.npm.path ||
    npm.version !== reviewed.npm.version ||
    npm.entrypointSha256 !== reviewed.npm.entrypointSha256 ||
    JSON.stringify(now) !== JSON.stringify(reviewed.runtime)
  )
    throw new ProjectError(
      "RUNTIME_CHANGED",
      "The npm or Node runtime changed since review. Nothing was created; resolve and review again.",
      1,
    );
  let verificationEnv: VerificationEnv | undefined;
  // Only a reviewed verification run reads the file, and only to compare it.
  if (reviewed.verify && reviewed.verificationEnv) {
    verificationEnv = await loadVerificationEnv(reviewed.verificationEnv.path);
    const a = verificationEnv.reference;
    const b = reviewed.verificationEnv;
    if (a.sha256 !== b.sha256 || a.size !== b.size || a.identity !== b.identity)
      throw new ProjectError(
        "REVIEW_CHANGED",
        "The verification environment file changed since review. Nothing was created; review again.",
        1,
      );
  }
  return { npm, ...(verificationEnv ? { verificationEnv } : {}) };
}

/** Short, stable remedies for resolution failures; the code stays visible. */
export function resolveRemedy(code: string): string | undefined {
  return (
    {
      METADATA_UNAVAILABLE:
        "Offline mode has no cached metadata for this. Turn Offline off, or use the bundled versions (verified channel).",
      REGISTRY_FAILED:
        "The registry request failed. Check the network and try Resolve again.",
      RESOLVE_TIMEOUT:
        "Resolution took too long. Try again, or use the verified channel.",
      NO_SUPPORTED_VERSION:
        "No supported stable version matched. The reviewed ranges may need an update.",
      POLICY_PIN_CONFLICT:
        "Two policies pin the same package differently. Remove or reorder one.",
      UNSUPPORTED_POLICY_PIN:
        "A policy pins a version outside the reviewed support range.",
      POLICY_GROUP_CONFLICT:
        "A policy pin conflicts with a compatible dependency group. Adjust the pin.",
      NODE_INCOMPATIBLE: "A selected package needs a different Node version.",
      NPM_UNAVAILABLE:
        "A working npm installation is required to record the runtime.",
      TARGET_EXISTS:
        "That destination already exists. Choose another name or output folder.",
      INVALID_OUTPUT:
        "The output folder must exist. Choose an existing parent folder.",
      INVALID_EXECUTION: "Fix the setup settings shown, then resolve again.",
      RUNTIME_CHANGED:
        "Node or npm changed. Resolve again to review the current runtime.",
      INVALID_VERIFICATION_VALUE:
        "A selected verification value is multiline, too long or has control characters.",
      AUTH_GROUP_UNAVAILABLE:
        "Auth needs the fresh channel so its package group can be frozen.",
      NEXT_GROUP_UNAVAILABLE:
        "Next.js needs the fresh channel so its package group can be frozen.",
    } as Record<string, string>
  )[code];
}

/**
 * Save a plan as a new file in the existing SetupPlan format. The write is
 * exclusive: an existing file is never overwritten, and the file holds no UI
 * preferences or secrets (a plan has none).
 */
export async function savePlan(plan: SetupPlan, path: string): Promise<string> {
  if (!path || path.length > 4096 || path.includes("\0"))
    throw new ProjectError(
      "INVALID_PATH",
      "Enter a file path (at most 4096 characters).",
    );
  const target = resolve(path);
  const body = `${JSON.stringify(parsePlan(plan), null, 2)}\n`;
  try {
    const handle = await open(target, "wx", 0o644);
    try {
      await handle.writeFile(body);
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST")
      throw new ProjectError(
        "FILE_EXISTS",
        `Already exists; it was not changed: ${target}`,
      );
    if (code === "ENOENT")
      throw new ProjectError(
        "INVALID_OUTPUT",
        `The folder for ${target} does not exist.`,
      );
    throw new ProjectError("WRITE_FAILED", `Cannot write ${target}.`);
  }
  return target;
}
