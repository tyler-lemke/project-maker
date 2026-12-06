import {
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { ProjectError } from "../domain/errors.js";
import { canonicalJson, digest } from "../domain/json.js";
import { validatePaths } from "../generator/pack.js";
import { acquireProjectLock, type ProjectLock } from "../operations/lock.js";
import { loadArtifact } from "./artifacts.js";
import { readRecord, writeRecord } from "./cache.js";
import {
  artifactLimits,
  hashSchema,
  type SourceArtifact,
} from "./contracts.js";
import { byteDigest } from "./filesystem.js";
import { planRecommendation } from "./planner.js";

const upgradeSchema = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal("managed-upgrade"),
  id: hashSchema,
  project: z.string().min(1),
  baseline: hashSchema,
  target: hashSchema,
  marker: hashSchema,
  state: hashSchema.nullable(),
  keepLocal: z.array(z.string()).max(5000),
  blockers: z.array(z.string()),
  changes: z
    .array(
      z.strictObject({
        path: z.string(),
        before: hashSchema.nullable(),
        after: hashSchema.nullable(),
        action: z.enum(["write", "remove", "keep", "conflict"]),
        preview: z
          .strictObject({
            base: z.string().nullable(),
            local: z.string().nullable(),
            target: z.string().nullable(),
          })
          .optional(),
        reviewNote: z.string().optional(),
      }),
    )
    .max(5000),
});
export type UpgradePlan = z.infer<typeof upgradeSchema>;
const upgradeDigest = (plan: UpgradePlan): string => {
  const { id: _id, ...data } = plan;
  void _id;
  return digest(canonicalJson(data));
};

async function safePath(
  root: string,
  path: string,
  create = false,
): Promise<string> {
  const parts = path.split("/");
  let parent = root;
  for (const part of parts.slice(0, -1)) {
    parent = join(parent, part);
    if (create)
      await mkdir(parent).catch((error) => {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      });
    const stat = await lstat(parent).catch((error) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    });
    if (!stat && !create) break;
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink()))
      throw new ProjectError(
        "UNSAFE_UPGRADE",
        `Linked/non-directory ancestor: ${path}.`,
      );
  }
  return join(root, path);
}
async function localFile(
  root: string,
  path: string,
): Promise<Buffer | undefined> {
  const name = await safePath(root, path);
  const stat = await lstat(name).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  });
  if (!stat) return undefined;
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.nlink !== 1 ||
    stat.size > artifactLimits.fileBytes
  )
    throw new ProjectError(
      "UNSAFE_UPGRADE",
      `Refusing linked or nonregular managed file: ${path}.`,
    );
  return readFile(name);
}
function migrationBlockers(
  base: SourceArtifact,
  target: SourceArtifact,
): string[] {
  const a = base.plan,
    b = target.plan;
  const ra = planRecommendation(a),
    rb = planRecommendation(b);
  const blockers: string[] = [];
  if (
    a.adapter !== b.adapter ||
    a.recipe !== b.recipe ||
    ra.topology !== rb.topology ||
    ra.storage !== rb.storage ||
    canonicalJson(a.features ?? []) !== canonicalJson(b.features ?? [])
  )
    blockers.push(
      "Framework, topology, storage or feature changes require a manual migration.",
    );
  const old = new Map(base.files.map((f) => [f.path, f.sha256]));
  const desired = new Map(target.files.map((f) => [f.path, f.sha256]));
  if (
    [...new Set([...old.keys(), ...desired.keys()])].some(
      (path) =>
        /^(?:backend\/)?migrations\//.test(path) &&
        old.get(path) !== desired.get(path),
    )
  )
    blockers.push(
      "Database migration changes require a reviewed migration procedure.",
    );
  for (const key of ["expo", "reactNative", "pg"] as const)
    if (
      a.snapshot.catalog.versions[key].split(".")[0] !==
      b.snapshot.catalog.versions[key].split(".")[0]
    )
      blockers.push(
        `A major ${key} change requires a manual compatibility review.`,
      );
  for (const key of ["next", "better-auth"] as const)
    if (
      a.snapshot.extras?.[key]?.split(".")[0] !==
      b.snapshot.extras?.[key]?.split(".")[0]
    )
      blockers.push(`A major ${key} change requires a manual migration.`);
  return blockers;
}
export async function planUpgrade(
  project: string,
  reference: string,
  options: { cache?: string; keepLocal?: string[] } = {},
): Promise<UpgradePlan> {
  const root = await realpath(resolve(project));
  const marker = await localFile(root, "project-maker.json");
  if (!marker)
    throw new ProjectError(
      "UPGRADE_BASELINE_MISSING",
      "This project has no captured source baseline. Legacy starters need an explicitly captured migration baseline.",
    );
  const data = JSON.parse(marker.toString("utf8")) as {
    schemaVersion?: number;
    artifact?: string;
  };
  if (data.schemaVersion !== 2 || !data.artifact)
    throw new ProjectError(
      "UPGRADE_BASELINE_MISSING",
      "Managed upgrades require a version 2 completion manifest.",
    );
  const stateBytes = await localFile(root, "project-maker.state.json");
  const state = stateBytes
    ? (JSON.parse(stateBytes.toString("utf8")) as {
        managedArtifact?: string;
        installedArtifact?: string;
      })
    : undefined;
  const baseline =
    state?.managedArtifact ?? state?.installedArtifact ?? data.artifact;
  const base = await loadArtifact(baseline, options.cache),
    target = await loadArtifact(reference, options.cache);
  const old = new Map(base.artifact.files.map((f) => [f.path, f.sha256]));
  const next = new Map(target.artifact.files.map((f) => [f.path, f.sha256]));
  const paths = [...new Set([...old.keys(), ...next.keys()])].sort();
  validatePaths(paths, false, artifactLimits.files);
  const keepLocal = [...new Set(options.keepLocal ?? [])].sort();
  if (keepLocal.some((p) => !paths.includes(p)))
    throw new ProjectError(
      "UNKNOWN_UPGRADE_CHOICE",
      "Keep-local choices must name files in the managed inventory.",
    );
  const changes: UpgradePlan["changes"] = [];
  let previewBytes = 0;
  for (const path of paths) {
    const local = await localFile(root, path);
    const before = local ? byteDigest(local) : null;
    const after = next.get(path) ?? null;
    const previous = old.get(path) ?? null;
    const action =
      before === after
        ? "keep"
        : keepLocal.includes(path)
          ? "keep"
          : before === previous
            ? after
              ? "write"
              : "remove"
            : after === previous
              ? "keep"
              : "conflict";
    const text = (value: Buffer | undefined): string | null =>
      value ? value.toString("utf8") : null;
    const versions = [
      base.files.get(path)?.data,
      local,
      target.files.get(path)?.data,
    ];
    const bytes = versions.reduce(
      (total, value) => total + (value?.length ?? 0),
      0,
    );
    const readable = versions.every(
      (value) =>
        !value ||
        (value.length <= 16384 &&
          Buffer.from(value.toString("utf8")).equals(value) &&
          !value.includes(0)),
    );
    const preview =
      action !== "keep" && readable && previewBytes + bytes <= 750000
        ? {
            base: text(versions[0]),
            local: text(versions[1]),
            target: text(versions[2]),
          }
        : undefined;
    if (preview) previewBytes += bytes;
    changes.push({
      path,
      before,
      after,
      action,
      ...(preview
        ? { preview }
        : action !== "keep"
          ? {
              reviewNote:
                "Binary/large file or preview budget exceeded: inspect the baseline and target artifacts before apply.",
            }
          : {}),
    });
  }
  const plan: UpgradePlan = {
    schemaVersion: 1,
    kind: "managed-upgrade",
    id: "0".repeat(64),
    project: root,
    baseline: base.artifact.id,
    target: target.artifact.id,
    marker: byteDigest(marker),
    state: stateBytes ? byteDigest(stateBytes) : null,
    keepLocal,
    blockers: migrationBlockers(base.artifact, target.artifact),
    changes,
  };
  plan.id = upgradeDigest(plan);
  return plan;
}
/** Parse a review and check that its digest still matches its contents. */
export function parseUpgradePlan(input: unknown): UpgradePlan {
  const plan = upgradeSchema.parse(input);
  if (plan.id !== upgradeDigest(plan))
    throw new ProjectError(
      "UPGRADE_MISMATCH",
      "Upgrade plan hash does not match its review.",
    );
  return plan;
}
export interface ApplyProgress {
  /** backup: the recovery folder exists; action: one file action completed. */
  phase: "backup" | "action";
  backup: string;
  total: number;
  /** Actions finished so far, in order. */
  completed: string[];
}
export interface ApplyOptions {
  /** Stops at the next safe action boundary; nothing is rolled back. */
  signal?: AbortSignal;
  onProgress?: (progress: ApplyProgress) => void;
  /** A lease the caller already holds; otherwise the engine takes and releases its own. */
  lock?: ProjectLock;
}
/**
 * Explicit application revalidates the complete review and saves backups
 * before any change. It holds the project's exclusive operation lease from
 * before the first precondition check until the managed state has advanced.
 */
export async function applyUpgrade(
  input: unknown,
  cache?: string,
  options: ApplyOptions = {},
): Promise<{ project: string; backup: string; changed: string[] }> {
  const plan = parseUpgradePlan(input);
  const own = options.lock
    ? undefined
    : await acquireProjectLock(plan.project, randomUUID());
  try {
    return await applyHeld(plan, cache, options);
  } finally {
    // Only a lease taken here is released here; a replaced lock is preserved.
    await own?.release().catch(() => undefined);
  }
}
async function applyHeld(
  plan: UpgradePlan,
  cache: string | undefined,
  options: ApplyOptions,
): Promise<{ project: string; backup: string; changed: string[] }> {
  const current = await planUpgrade(plan.project, plan.target, {
    ...(cache ? { cache } : {}),
    keepLocal: plan.keepLocal,
  });
  if (current.id !== plan.id)
    throw new ProjectError(
      "UPGRADE_STALE",
      "Project files changed after review. Create a new upgrade plan.",
    );
  if (plan.blockers.length || plan.changes.some((f) => f.action === "conflict"))
    throw new ProjectError(
      "UPGRADE_REVIEW_REQUIRED",
      "Resolve conflicts with --keep-local or perform the listed manual migrations before applying.",
      2,
      {
        blockers: plan.blockers,
        conflicts: plan.changes
          .filter((f) => f.action === "conflict")
          .map((f) => f.path),
      },
    );
  const { files } = await loadArtifact(plan.target, cache);
  // This sidecar namespace never participates in source artifacts or deletion.
  const privateDir = join(plan.project, ".project-maker");
  await mkdir(privateDir, { mode: 0o700 }).catch((error) => {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  });
  const stat = await lstat(privateDir);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new ProjectError(
      "UNSAFE_UPGRADE",
      "Upgrade backup directory is linked or invalid.",
    );
  const backup = join(privateDir, `upgrade-${plan.id}-${Date.now()}`);
  await mkdir(backup, { mode: 0o700 });
  const changed = plan.changes.filter(
    (f) => f.action === "write" || f.action === "remove",
  );
  for (const [index, item] of changed.entries()) {
    const bytes = await localFile(plan.project, item.path);
    if (bytes)
      await writeFile(join(backup, `${index}.before`), bytes, {
        flag: "wx",
        mode: 0o600,
      });
  }
  await writeFile(
    join(backup, "review.json"),
    JSON.stringify(plan, null, 2) + "\n",
    { flag: "wx", mode: 0o600 },
  );
  const completed: string[] = [];
  options.onProgress?.({
    phase: "backup",
    backup,
    total: changed.length,
    completed: [],
  });
  try {
    for (const item of changed) {
      if (options.signal?.aborted)
        throw new ProjectError(
          "UPGRADE_CANCELLED",
          "Stopped at a safe action boundary.",
          130,
        );
      const bytes = await localFile(plan.project, item.path);
      if ((bytes ? byteDigest(bytes) : null) !== item.before)
        throw new ProjectError(
          "UPGRADE_STALE",
          `File changed during apply: ${item.path}.`,
        );
      const path = await safePath(plan.project, item.path, true);
      if (item.action === "remove") await unlink(path);
      else {
        const file = files.get(item.path)!;
        const temporary = join(
          dirname(path),
          `.pm-${plan.id.slice(0, 16)}-${completed.length}.tmp`,
        );
        await writeFile(temporary, file.data, {
          flag: "wx",
          mode: file.executable ? 0o755 : 0o644,
        });
        // Check again after staging. Ambiguous failures keep the staged bytes and backups for inspection.
        const latest = await localFile(plan.project, item.path);
        if ((latest ? byteDigest(latest) : null) !== item.before)
          throw new ProjectError(
            "UPGRADE_STALE",
            `File changed while staging: ${item.path}.`,
          );
        await rename(temporary, path);
      }
      completed.push(item.path);
      await writeRecord(join(backup, "progress.json"), { completed });
      options.onProgress?.({
        phase: "action",
        backup,
        total: changed.length,
        completed: [...completed],
      });
    }
    const state = (await readRecord(
      join(plan.project, "project-maker.state.json"),
    )) as Record<string, unknown> | undefined;
    // Original completion manifest is immutable. The managed baseline advances last.
    await writeRecord(join(plan.project, "project-maker.state.json"), {
      ...state,
      schemaVersion: 1,
      kind: "project-state",
      managedArtifact: plan.target,
      upgradedAt: new Date().toISOString(),
      upgradeReview: plan.id,
      installation: "required after source upgrade",
    });
    return { project: plan.project, backup, changed: completed };
  } catch (error) {
    throw new ProjectError(
      "UPGRADE_INTERRUPTED",
      `Upgrade stopped. Inspect ${backup}; completed files and original backups are recorded. Create a new review before continuing.`,
      1,
      {
        completed,
        backup,
        cancelled:
          error instanceof ProjectError && error.code === "UPGRADE_CANCELLED",
        cause: error instanceof Error ? error.message : String(error),
      },
    );
  }
}
