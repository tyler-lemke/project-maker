import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { ProjectError } from "../domain/errors.js";
import { terminalSafe } from "../operations/sanitize.js";
import { cacheDirectory } from "../setup/cache.js";
import { cacheInventory } from "../setup/cache-manager.js";
import { readBlob } from "../setup/artifacts.js";
import { type SetupPlan } from "../setup/contracts.js";
import { diagnose, type DoctorCheck } from "../setup/doctor.js";
import { inspectVerified } from "../setup/snapshots.js";
import { readArtifactRecord } from "./artifact-record.js";
import { describeEvidence } from "./evidence.js";
import { inspectRun, listRuns } from "./runs.js";
import {
  reviewUpgrade,
  startUpgrade,
  type UpgradeApplyResult,
} from "./upgrades.js";
import type { ApplyProgress } from "../setup/upgrades.js";
import { exportStoredArtifact, replayArtifact } from "./artifact-operations.js";

const PREVIEW_READ_LIMIT = 256 * 1024;
const PREVIEW_LINES = 40;
const PREVIEW_COLUMNS = 200;
const NAME = /^[a-z][a-z0-9-]{0,62}$/;

export interface DoctorReport {
  ready: boolean;
  checks: DoctorCheck[];
  nativeExecution: "not performed";
  /** What the probes were chosen for. Without a frozen plan only base checks run. */
  scope: { planId?: string; output: string };
}
export interface InventoryReport {
  root: string;
  artifacts: {
    id: string;
    recipe: string;
    lockCaptured: boolean;
    createdAt: string;
    bytes: number;
  }[];
  blobBytes: number;
  corrupt: string[];
  dependencies: "not assessed";
}
export type BlobState = "present" | "missing" | "invalid";
export interface ArtifactEvidence {
  /**
   * this-artifact: a promoted verification record names this artifact.
   * other-artifact: a promoted record exists but for a different artifact.
   * none/unreadable: nothing applies; metadata-only: version pins, not execution.
   */
  status:
    | "this-artifact"
    | "other-artifact"
    | "none"
    | "unreadable"
    | "metadata-only";
  label: string;
  detail: string;
  stages: { stage: string; status: string }[];
}
export interface ArtifactReport {
  id: string;
  recipe: string;
  adapter: string;
  app: string;
  /** Captured package name; replay keeps it whatever the destination is called. */
  name: string;
  planId: string;
  createdAt: string;
  lockCaptured: boolean;
  lockDigest?: string;
  generatorVersion: string;
  files: {
    path: string;
    bytes: number;
    sha256: string;
    executable: boolean;
    blob: BlobState;
  }[];
  bytes: number;
  evidence: ArtifactEvidence;
}
export interface FilePreview {
  path: string;
  bytes: number;
  sha256: string;
  executable: boolean;
  kind: "text" | "binary" | "too-large";
  /** Display-safe text; control sequences are removed, never executed. */
  lines: string[];
  truncated: boolean;
}
export { readArtifactRecord };
export type ArtifactOpRequest =
  | { kind: "export"; id: string; destination: string; cache?: string }
  | {
      kind: "replay";
      id: string;
      output?: string;
      name?: string;
      cache?: string;
    };
export interface ArtifactOpReview {
  kind: "export" | "replay";
  artifactId: string;
  lockCaptured: boolean;
  fileCount: number;
  executableCount: number;
  bytes: number;
  capturedName: string;
  /** Canonical absolute destination; a new path that must not exist. */
  destination: string;
  /** Why this cannot proceed, if it cannot. */
  collision?: { code: string; message: string };
}
export interface ArtifactOpResult {
  kind: "export" | "replay";
  path: string;
  runId: string;
  artifactId: string;
  lockCaptured: boolean;
}

/** Read-only tool probes, once, for the frozen plan and output selection. */
export async function runDiagnostics(
  plan: SetupPlan | undefined,
  options: { output?: string; signal?: AbortSignal } = {},
): Promise<DoctorReport> {
  const report = await diagnose(plan, options);
  return {
    ...report,
    scope: {
      ...(plan ? { planId: plan.id } : {}),
      output: resolve(options.output ?? "."),
    },
  };
}

/** The guarded inventory; it creates and changes nothing. */
export async function readInventory(cache?: string): Promise<InventoryReport> {
  return { ...(await cacheInventory(cache)), dependencies: "not assessed" };
}

async function artifactEvidence(
  artifact: Awaited<ReturnType<typeof readArtifactRecord>>,
  cache?: string,
): Promise<ArtifactEvidence> {
  const snapshot = artifact.plan.snapshot;
  const metadata = describeEvidence(snapshot, artifact.plan.recipe);
  const recorded = await inspectVerified(snapshot.catalog, cache);
  if (recorded.status === "unreadable")
    return {
      status: "unreadable",
      label: "The verification record could not be read",
      detail: terminalSafe(recorded.reason).text.slice(0, 200),
      stages: [],
    };
  const evidence =
    recorded.status === "present" ? recorded.snapshot.evidence : undefined;
  if (evidence?.artifactId === artifact.id)
    return {
      status: "this-artifact",
      label: `Verification recorded for this artifact (${evidence.checkedAt})`,
      detail:
        "Stages ran for this exact artifact, runtime and scope only. Stages marked unavailable or omitted were not run.",
      stages: evidence.results.map((r) => ({
        stage: r.stage,
        status: r.status,
      })),
    };
  if (evidence)
    return {
      status: "other-artifact",
      label: "A promoted record exists, but for another artifact",
      detail: `It names artifact ${evidence.artifactId.slice(0, 12)}. It says nothing about this one.`,
      stages: [],
    };
  return {
    status: metadata.status === "not-assessed" ? "none" : "metadata-only",
    label:
      metadata.status === "not-assessed"
        ? "No verification record for this artifact"
        : metadata.label,
    detail:
      metadata.status === "not-assessed"
        ? "Nothing was executed against this artifact that is recorded here."
        : `${metadata.detail} This is version metadata, not execution evidence.`,
    stages: [],
  };
}

/**
 * Describe one cached artifact without creating, hashing or executing
 * anything. Blobs are only stat-ed; their digests are checked when a file is
 * previewed, exported or replayed.
 */
export async function inspectArtifact(
  id: string,
  cache?: string,
): Promise<ArtifactReport> {
  const artifact = await readArtifactRecord(id, cache);
  const blobs = join(cacheDirectory(cache), "blobs");
  const files: ArtifactReport["files"] = [];
  for (const file of artifact.files) {
    const stat = await lstat(join(blobs, file.sha256)).catch(() => undefined);
    files.push({
      ...file,
      blob: !stat
        ? "missing"
        : stat.isFile() &&
            !stat.isSymbolicLink() &&
            stat.nlink === 1 &&
            stat.size === file.bytes
          ? "present"
          : "invalid",
    });
  }
  return {
    id: artifact.id,
    recipe: artifact.plan.recipe,
    adapter: artifact.plan.adapter,
    app: artifact.plan.profile.app,
    name: artifact.plan.profile.name,
    planId: artifact.plan.id,
    createdAt: artifact.plan.createdAt,
    lockCaptured: Boolean(artifact.lockDigest),
    ...(artifact.lockDigest ? { lockDigest: artifact.lockDigest } : {}),
    generatorVersion: artifact.plan.generatorVersion,
    files,
    bytes: files.reduce((n, f) => n + f.bytes, 0),
    evidence: await artifactEvidence(artifact, cache),
  };
}

/** A bounded, display-safe look at one captured file. Nothing is executed. */
export async function previewArtifactFile(
  id: string,
  path: string,
  cache?: string,
): Promise<FilePreview> {
  const artifact = await readArtifactRecord(id, cache);
  const file = artifact.files.find((f) => f.path === path);
  if (!file)
    throw new ProjectError(
      "INVALID_ARTIFACT",
      "That file is not part of this artifact.",
      2,
    );
  const base = {
    path: file.path,
    bytes: file.bytes,
    sha256: file.sha256,
    executable: file.executable,
  };
  if (file.bytes > PREVIEW_READ_LIMIT)
    return { ...base, kind: "too-large", lines: [], truncated: false };
  const data = await readBlob(
    join(cacheDirectory(cache), "blobs", file.sha256),
    file.bytes,
    file.sha256,
  );
  if (data.subarray(0, 8000).includes(0))
    return { ...base, kind: "binary", lines: [], truncated: false };
  const all = new TextDecoder().decode(data).split(/\r?\n/);
  return {
    ...base,
    kind: "text",
    lines: all
      .slice(0, PREVIEW_LINES)
      .map((line) => terminalSafe(line).text.slice(0, PREVIEW_COLUMNS)),
    truncated: all.length > PREVIEW_LINES,
  };
}

/** What an export or replay would create, and why it could not proceed. */
export async function reviewArtifactOperation(
  request: ArtifactOpRequest,
): Promise<ArtifactOpReview> {
  const artifact = await readArtifactRecord(request.id, request.cache);
  const target =
    request.kind === "export"
      ? resolve(request.destination)
      : join(
          resolve(request.output ?? "."),
          request.name ?? artifact.plan.profile.name,
        );
  const name = basename(target);
  const parent = await realpath(dirname(target)).catch(() => undefined);
  const destination = join(parent ?? dirname(target), name);
  let collision: ArtifactOpReview["collision"];
  if (!NAME.test(name))
    collision = {
      code: "INVALID_NAME",
      message:
        "The destination folder name must be lowercase letters, numbers and hyphens, starting with a letter.",
    };
  else if (!parent || !(await lstat(parent)).isDirectory())
    collision = {
      code: "INVALID_OUTPUT",
      message: "The destination's parent folder must already exist.",
    };
  else if (await lstat(destination).catch(() => undefined))
    collision = {
      code: "DESTINATION_EXISTS",
      message: "That path already exists. Nothing is ever overwritten.",
    };
  return {
    kind: request.kind,
    artifactId: artifact.id,
    lockCaptured: Boolean(artifact.lockDigest),
    fileCount: artifact.files.length,
    executableCount: artifact.files.filter((f) => f.executable).length,
    bytes: artifact.files.reduce((n, f) => n + f.bytes, 0),
    capturedName: artifact.plan.profile.name,
    destination,
    ...(collision ? { collision } : {}),
  };
}

/**
 * Run the reviewed export or replay through the journaled operations. The
 * review is recomputed first, so a destination that appeared or an artifact
 * that changed since it was shown stops here.
 */
export async function runArtifactOperation(
  request: ArtifactOpRequest,
  reviewed: ArtifactOpReview,
): Promise<ArtifactOpResult> {
  const current = await reviewArtifactOperation(request);
  if (
    current.artifactId !== reviewed.artifactId ||
    current.destination !== reviewed.destination
  )
    throw new ProjectError(
      "REVIEW_CHANGED",
      "The reviewed destination or artifact changed. Review it again.",
      1,
    );
  if (current.collision)
    throw new ProjectError(
      current.collision.code,
      current.collision.message,
      1,
    );
  const settings = request.cache ? { cache: request.cache } : {};
  const done =
    request.kind === "export"
      ? await exportStoredArtifact(request.id, request.destination, settings)
      : await replayArtifact(request.id, {
          ...settings,
          ...(request.name ? { name: request.name } : {}),
          ...(request.output ? { output: request.output } : {}),
        });
  return {
    kind: request.kind,
    path: done.path,
    runId: done.runId,
    artifactId: done.artifactId,
    lockCaptured: done.lockCaptured,
  };
}

/** The services the Inspect screen calls; replaceable so tests can count calls. */
export interface InspectionServices {
  diagnose: typeof runDiagnostics;
  inventory: typeof readInventory;
  artifact: typeof inspectArtifact;
  preview: typeof previewArtifactFile;
  review: typeof reviewArtifactOperation;
  run: typeof runArtifactOperation;
  /** Read-only operation history. */
  history: (cache?: string) => ReturnType<typeof listRuns>;
  runDetail: (
    cache: string | undefined,
    runId: string,
  ) => ReturnType<typeof inspectRun>;
  /** Builds the engine's review; reads only. */
  upgradeReview: typeof reviewUpgrade;
  /** Applies a displayed review; aborting `signal` halts at the next safe action boundary. */
  upgradeApply: (
    plan: unknown,
    options: {
      cache?: string;
      signal: AbortSignal;
      onProgress: (progress: ApplyProgress) => void;
    },
  ) => Promise<UpgradeApplyResult>;
}
export const defaultInspection: InspectionServices = {
  diagnose: runDiagnostics,
  inventory: readInventory,
  artifact: inspectArtifact,
  preview: previewArtifactFile,
  review: reviewArtifactOperation,
  run: runArtifactOperation,
  history: (cache) => listRuns(cache),
  runDetail: inspectRun,
  upgradeReview: reviewUpgrade,
  upgradeApply: (plan, options) =>
    startUpgrade(plan, {
      ...(options.cache ? { cache: options.cache } : {}),
      signal: options.signal,
      processSignals: true,
      onProgress: options.onProgress,
    }).done,
};
