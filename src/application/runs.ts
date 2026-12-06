import { createHash } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { GENERATOR_VERSION } from "../domain/catalog.js";
import { ProjectError, messageOf } from "../domain/errors.js";
import type {
  OperationEvent,
  OperationKind,
  StepStatus,
} from "../operations/contracts.js";
import { listRunIds, readRun, type RunRecord } from "../operations/journal.js";
import {
  inspectLock,
  ownerProof,
  type LockInspection,
  type LockRecord,
} from "../operations/lock.js";
import { terminalSafe } from "../operations/sanitize.js";
import type { SourceArtifact } from "../setup/contracts.js";
import { readArtifactRecord } from "./artifact-record.js";

const MANAGED_LIMIT = 1024 * 1024;
const LOCK_LIMIT = 16 * 1024 * 1024;
const MAX_PROBLEMS = 50;
const sha = (data: Buffer | string): string =>
  createHash("sha256").update(data).digest("hex");

export type RunState = "complete" | "incomplete" | "corrupt" | "unsupported";
export interface Blocker {
  /** Stable machine-readable reason. */
  code: string;
  message: string;
  remedy?: string;
}
/** Everything a retry freezes; any difference at execution time makes the review stale. */
export interface RetryFreeze {
  runId: string;
  project: string;
  sourceArtifactId: string;
  manifestSha256: string;
  stateSha256: string | null;
  lockSha256: string | null;
  installedArtifactId: string | null;
  disposition: "captured-lock" | "no-lock";
  generatorVersion: string;
}
export interface RetryEligibility {
  eligible: boolean;
  /** Only these may run; creator, publication and migrations are never retried. */
  actions: ("install" | "verify")[];
  blockers: Blocker[];
  freeze?: RetryFreeze;
}
export interface LockView {
  state: LockInspection["state"];
  /** Diagnostic only: it never authorizes anything by itself. */
  owner?: Pick<LockRecord, "runId" | "pid" | "createdAt">;
  problems: string[];
  /** Whether a same-host absent-owner proof exists right now. */
  releasable: boolean;
  releaseBlocked?: { code: string; message: string };
}
export interface RunSummary {
  schemaVersion: 1;
  runId: string;
  variant: OperationKind | "unknown";
  state: RunState;
  createdAt?: string;
  /** What the record says happened, not what is on disk now. */
  declared: StepStatus;
  project?: string;
  cancelled: boolean;
  problems: string[];
}
export interface RunInspection extends RunSummary {
  lastBoundary?: { type: string; sequence: number; observedAt: string };
  incompleteTail?: number;
  auditGap: boolean;
  sourceArtifactId?: string;
  installedArtifactId?: string;
  evidence?: { path: string; sha256: string };
  error?: { code: string; message: string };
  /** What is actually on disk now; compared without executing anything. */
  observed?: {
    source: "verified" | "changed" | "missing" | "not-recorded";
    install: "captured" | "not-captured" | "changed" | "unknown";
  };
  lock: LockView;
  retry: RetryEligibility;
}

const clean = (text: string, max = 300): string =>
  terminalSafe(text).text.slice(0, max);

function declaredStatus(record: RunRecord): StepStatus {
  if (record.result) return record.result.status;
  const finished = record.events.find((e) => e.type === "operation.finished");
  if (finished?.type === "operation.finished") return finished.status;
  // No closing record: report only what the boundaries prove.
  const published = record.events.some((e) => e.type === "source.published");
  const captured = record.events.some((e) => e.type === "lock.captured");
  const intent = record.intent;
  const wantsInstall =
    intent?.variant === "generate" || intent?.variant === "retry"
      ? intent.install || intent.verify
      : false;
  const wantsVerify =
    intent?.variant === "generate" || intent?.variant === "retry"
      ? intent.verify
      : false;
  return {
    source: published ? "published" : "not-started",
    install: !wantsInstall
      ? "not-requested"
      : captured
        ? "completed"
        : "not-started",
    verification: wantsVerify ? "not-started" : "not-requested",
  };
}
function stateOf(record: RunRecord): RunState {
  if (!record.supported) return "unsupported";
  if (!record.intent || record.problems.length) return "corrupt";
  return record.events.some((e) => e.type === "operation.finished") ||
    record.result
    ? "complete"
    : "incomplete";
}
function projectOf(record: RunRecord): string | undefined {
  const intent = record.intent;
  if (intent?.variant === "generate")
    return join(intent.target.parent, intent.target.name);
  if (intent?.variant === "retry") return intent.target;
  return record.result?.project;
}
function summarize(record: RunRecord): RunSummary {
  const started = record.events.find((e) => e.type === "operation.started");
  const finished = record.events.find((e) => e.type === "operation.finished");
  const project = projectOf(record);
  return {
    schemaVersion: 1,
    runId: record.runId,
    variant: record.intent ? record.intent.variant : "unknown",
    state: stateOf(record),
    ...(record.intent ? { createdAt: record.intent.createdAt } : {}),
    declared: declaredStatus(record),
    ...(project ? { project } : {}),
    cancelled:
      record.result?.cancelled ??
      (finished?.type === "operation.finished" ? finished.cancelled : false) ??
      (started ? false : false),
    problems: record.problems.map((p) => clean(p)),
  };
}

/** The bounded history, newest first. Reads each record; changes nothing. */
export async function listRuns(
  cache?: string,
  limit = 200,
): Promise<{
  runs: RunSummary[];
  skipped: number;
  truncated: boolean;
}> {
  const { ids, skipped, truncated } = await listRunIds(cache, limit);
  const runs: RunSummary[] = [];
  for (const id of ids) {
    try {
      runs.push(summarize(await readRun(cache, id)));
    } catch (error) {
      runs.push({
        schemaVersion: 1,
        runId: id,
        variant: "unknown",
        state: "corrupt",
        declared: {
          source: "not-started",
          install: "not-requested",
          verification: "not-requested",
        },
        cancelled: false,
        problems: [clean(messageOf(error))],
      });
    }
  }
  return { runs, skipped, truncated };
}

interface Managed {
  state: "absent" | "ok" | "unsafe";
  bytes?: Buffer;
  sha256?: string;
  reason?: string;
}
/** A bounded regular, unlinked file inside a project; anything else is "unsafe". */
async function readManaged(path: string, limit: number): Promise<Managed> {
  const stat = await lstat(path).catch((error: NodeJS.ErrnoException) =>
    error.code === "ENOENT" || error.code === "ENOTDIR" ? undefined : null,
  );
  if (stat === undefined) return { state: "absent" };
  if (stat === null)
    return { state: "unsafe", reason: "It cannot be inspected." };
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)
    return { state: "unsafe", reason: "It is not a regular, unlinked file." };
  if (stat.size > limit) return { state: "unsafe", reason: "It is too large." };
  const bytes = await readFile(path);
  return { state: "ok", bytes, sha256: sha(bytes) };
}

export interface SourceProblem {
  code:
    | "SOURCE_MISSING"
    | "SOURCE_CHANGED"
    | "SOURCE_MODE"
    | "SOURCE_LINKED"
    | "SOURCE_CASE";
  path: string;
}
/**
 * Compare every captured source entry with the project: ancestors are real
 * directories, names match exactly (case), each file is regular and unlinked,
 * has the captured mode and bytes. Unrelated extra files and generated
 * output (node_modules, build) are neither read nor reported.
 */
export async function verifySourceTree(
  project: string,
  artifact: Pick<SourceArtifact, "files">,
): Promise<SourceProblem[]> {
  const problems: SourceProblem[] = [];
  const listings = new Map<string, string[] | undefined>();
  const names = async (directory: string) => {
    if (!listings.has(directory))
      listings.set(directory, await readdir(directory).catch(() => undefined));
    return listings.get(directory);
  };
  for (const file of artifact.files) {
    if (problems.length >= MAX_PROBLEMS) break;
    const parts = file.path.split("/");
    let directory = project;
    let failed: SourceProblem["code"] | undefined;
    for (const [index, part] of parts.entries()) {
      const last = index === parts.length - 1;
      const path = join(directory, part);
      const stat = await lstat(path).catch(() => undefined);
      if (!stat) {
        failed = "SOURCE_MISSING";
        break;
      }
      if (stat.isSymbolicLink() || (!last && !stat.isDirectory())) {
        failed = "SOURCE_LINKED";
        break;
      }
      if (!(await names(directory))?.includes(part)) {
        failed = "SOURCE_CASE";
        break;
      }
      directory = path;
    }
    if (failed) {
      problems.push({ code: failed, path: file.path });
      continue;
    }
    const target = join(project, ...parts);
    const stat = await lstat(target);
    if (!stat.isFile() || stat.nlink !== 1) {
      problems.push({ code: "SOURCE_LINKED", path: file.path });
      continue;
    }
    if (
      process.platform !== "win32" &&
      ((stat.mode & 0o111) !== 0) !== file.executable
    ) {
      problems.push({ code: "SOURCE_MODE", path: file.path });
      continue;
    }
    if (stat.size !== file.bytes || sha(await readFile(target)) !== file.sha256)
      problems.push({ code: "SOURCE_CHANGED", path: file.path });
  }
  return problems;
}

const blocker = (code: string, message: string, remedy?: string): Blocker => ({
  code,
  message,
  ...(remedy ? { remedy } : {}),
});
const SOURCE_REMEDY =
  "Replay the artifact into a new destination (artifact replay) instead of changing this project.";

interface ProjectAssessment {
  observed: NonNullable<RunInspection["observed"]>;
  blockers: Blocker[];
  freeze?: RetryFreeze;
}
/**
 * The complete comparison of a project with the run that created it. It is
 * used provisionally by `show` and again, authoritatively, under the lock
 * before a retry. It never executes anything.
 */
export async function assessProject(
  cache: string | undefined,
  record: RunRecord,
): Promise<ProjectAssessment> {
  const blockers: Blocker[] = [];
  const observed: ProjectAssessment["observed"] = {
    source: "not-recorded",
    install: "unknown",
  };
  const intent = record.intent;
  if (!intent || !record.supported)
    return {
      observed,
      blockers: [
        blocker(
          record.supported ? "RUN_CORRUPT" : "RUN_UNSUPPORTED",
          record.supported
            ? "The run record is damaged, so nothing can be proven from it."
            : "The run record uses a schema this version does not support.",
          "Inspect it as history only.",
        ),
      ],
    };
  if (intent.variant !== "generate" && intent.variant !== "retry")
    return {
      observed,
      blockers: [
        blocker(
          "NOT_RETRYABLE",
          `A ${intent.variant} run created no project that can be retried.`,
        ),
      ],
    };
  if (record.problems.length)
    blockers.push(
      blocker(
        "RUN_CORRUPT",
        "The run record has validation problems.",
        "Inspect it as history only.",
      ),
    );
  const published = record.events.find((e) => e.type === "source.published");
  if (published?.type !== "source.published" && intent.variant === "generate")
    return {
      observed,
      blockers: [
        ...blockers,
        blocker(
          "SOURCE_NOT_PUBLISHED",
          "No completed source publication is recorded; an incomplete destination is never resumed.",
          "Start a new generation into a new destination.",
        ),
      ],
    };
  const artifactId =
    intent.variant === "retry"
      ? intent.artifactId
      : (published as Extract<OperationEvent, { type: "source.published" }>)
          .artifactId;
  const manifestDigest =
    published?.type === "source.published"
      ? published.manifestDigest
      : undefined;
  const target =
    intent.variant === "generate"
      ? join(intent.target.parent, intent.target.name)
      : intent.target;
  let artifact: SourceArtifact;
  try {
    artifact = await readArtifactRecord(artifactId, cache);
  } catch (error) {
    return {
      observed,
      blockers: [
        ...blockers,
        blocker(
          "CACHE_PROVENANCE_MISSING",
          `The captured source artifact is not available: ${clean(messageOf(error))}`,
          "Restore the cache that holds it; a retry never recreates a source.",
        ),
      ],
    };
  }
  if (artifact.plan.generatorVersion !== GENERATOR_VERSION)
    blockers.push(
      blocker(
        "GENERATOR_MISMATCH",
        `The project was generated by ${artifact.plan.generatorVersion}; this is ${GENERATOR_VERSION}.`,
        SOURCE_REMEDY,
      ),
    );
  const root = await lstat(target).catch(() => undefined);
  if (!root?.isDirectory() || root.isSymbolicLink()) {
    observed.source = "missing";
    return {
      observed,
      blockers: [
        ...blockers,
        blocker(
          "PROJECT_MISSING",
          "The project folder no longer exists as a real directory.",
        ),
      ],
    };
  }
  const manifest = await readManaged(
    join(target, "project-maker.json"),
    MANAGED_LIMIT,
  );
  let manifestOk = false;
  if (manifest.state === "ok") {
    try {
      const parsed = JSON.parse(manifest.bytes!.toString("utf8")) as {
        artifact?: string;
        sourceReady?: boolean;
      };
      manifestOk =
        parsed.artifact === artifact.id &&
        parsed.sourceReady === true &&
        (manifestDigest === undefined || manifest.sha256 === manifestDigest);
    } catch {
      manifestOk = false;
    }
  }
  if (!manifestOk)
    blockers.push(
      blocker(
        "MANIFEST_MISMATCH",
        manifest.state === "ok"
          ? "The completion manifest differs from the recorded source."
          : "The completion manifest is missing or unsafe, so the source is not provably complete.",
        SOURCE_REMEDY,
      ),
    );
  const problems = await verifySourceTree(target, artifact);
  observed.source = !manifestOk || problems.length ? "changed" : "verified";
  for (const problem of problems.slice(0, 5))
    blockers.push(
      blocker(
        problem.code,
        `${problem.code.replace("SOURCE_", "").toLowerCase()}: ${clean(problem.path, 120)}`,
        SOURCE_REMEDY,
      ),
    );
  if (problems.length > 5)
    blockers.push(
      blocker("SOURCE_CHANGED", `${problems.length - 5} more source problems.`),
    );

  // Lock disposition: a captured lock means npm ci; otherwise only a proven absence allows npm install.
  const state = await readManaged(
    join(target, "project-maker.state.json"),
    MANAGED_LIMIT,
  );
  const lock = await readManaged(join(target, "package-lock.json"), LOCK_LIMIT);
  let disposition: RetryFreeze["disposition"] | undefined;
  let installedArtifactId: string | null = null;
  if (artifact.lockDigest) {
    // The lock is part of the captured source and was verified with it.
    disposition = "captured-lock";
    observed.install = "captured";
  } else if (state.state === "ok") {
    let parsed: {
      kind?: string;
      sourceArtifact?: string;
      installedArtifact?: string;
      lockDigest?: string;
    } = {};
    try {
      parsed = JSON.parse(state.bytes!.toString("utf8")) as typeof parsed;
    } catch {
      /* handled by the check below */
    }
    if (
      parsed.kind !== "project-state" ||
      parsed.sourceArtifact !== artifact.id ||
      !parsed.installedArtifact ||
      !parsed.lockDigest
    )
      blockers.push(
        blocker(
          "STATE_MISMATCH",
          "The managed state does not describe this source.",
          SOURCE_REMEDY,
        ),
      );
    else if (lock.state !== "ok" || lock.sha256 !== parsed.lockDigest) {
      observed.install = "changed";
      blockers.push(
        blocker(
          "LOCK_CHANGED",
          "package-lock.json differs from the captured lock.",
          "Restore the captured lock or replay the installed artifact into a new destination.",
        ),
      );
    } else {
      try {
        const installed = await readArtifactRecord(
          parsed.installedArtifact,
          cache,
        );
        if (installed.lockDigest !== parsed.lockDigest) throw new Error("lock");
        installedArtifactId = installed.id;
        disposition = "captured-lock";
        observed.install = "captured";
      } catch {
        blockers.push(
          blocker(
            "CACHE_PROVENANCE_MISSING",
            "The installed artifact that captured this lock is not in the cache.",
            "Restore the cache that holds it.",
          ),
        );
      }
    }
  } else if (state.state === "unsafe") {
    blockers.push(
      blocker(
        "STATE_UNSAFE",
        `project-maker.state.json is unsafe: ${state.reason}`,
        SOURCE_REMEDY,
      ),
    );
  } else if (lock.state === "absent") {
    disposition = "no-lock";
    observed.install = "not-captured";
  } else {
    observed.install = "changed";
    blockers.push(
      blocker(
        "UNCAPTURED_LOCK_PRESENT",
        "A package-lock.json exists that this tool did not capture. It is never deleted or adopted automatically.",
        "Review it yourself, or replay the source into a new destination.",
      ),
    );
  }
  const manifestSha256 = manifest.sha256;
  if (blockers.length || manifestSha256 === undefined || !disposition)
    return { observed, blockers };
  return {
    observed,
    blockers,
    freeze: {
      runId: record.runId,
      project: resolve(target),
      sourceArtifactId: artifact.id,
      manifestSha256,
      stateSha256: state.state === "ok" ? (state.sha256 ?? null) : null,
      lockSha256: lock.state === "ok" ? (lock.sha256 ?? null) : null,
      installedArtifactId,
      disposition,
      generatorVersion: GENERATOR_VERSION,
    },
  };
}

async function lockView(project: string | undefined): Promise<{
  view: LockView;
  inspection?: LockInspection;
}> {
  if (!project)
    return { view: { state: "absent", problems: [], releasable: false } };
  const inspection = await inspectLock(project).catch((): LockInspection => ({
    state: "unsafe",
    reason: "It cannot be inspected.",
  }));
  if (inspection.state === "absent")
    return {
      view: { state: "absent", problems: [], releasable: false },
      inspection,
    };
  if (inspection.state === "unsafe")
    return {
      view: {
        state: "unsafe",
        problems: [inspection.reason],
        releasable: false,
        releaseBlocked: { code: "UNSAFE_LOCK", message: inspection.reason },
      },
      inspection,
    };
  const view: LockView = {
    state: "present",
    ...(inspection.record
      ? {
          owner: {
            runId: inspection.record.runId,
            pid: inspection.record.pid,
            createdAt: inspection.record.createdAt,
          },
        }
      : {}),
    problems: inspection.problems,
    releasable: false,
  };
  if (!inspection.record)
    view.releaseBlocked = {
      code: "LOCK_UNREADABLE",
      message: "A lock without a valid owner record is never removed.",
    };
  else {
    const proof = await ownerProof(inspection.record);
    if (proof.proof === "absent-owner") view.releasable = true;
    else view.releaseBlocked = { code: proof.code, message: proof.message };
  }
  return { view, inspection };
}

/**
 * Read-only inspection of one run: what its records say, what is on disk now
 * and whether an install/verify retry is allowed. Acquires nothing, creates
 * nothing and executes nothing.
 */
export async function inspectRun(
  cache: string | undefined,
  runId: string,
): Promise<RunInspection> {
  const record = await readRun(cache, runId);
  const summary = summarize(record);
  const lastBoundary = record.lastBoundary
    ? {
        type: record.lastBoundary.type,
        sequence: record.lastBoundary.sequence,
        observedAt: record.lastBoundary.observedAt,
      }
    : undefined;
  const assessment = await assessProject(cache, record);
  const { view } = await lockView(summary.project);
  const blockers = [...assessment.blockers];
  if (view.state !== "absent")
    blockers.push(
      blocker(
        "OPERATION_LOCKED",
        view.state === "unsafe"
          ? "The project's operation lock is unsafe."
          : "An operation lock exists. It was not changed.",
        view.releasable
          ? "The recorded owner is gone on this host; release-lock can remove exactly this lock."
          : "Inspect the lock; source files are intact. Replay into a new destination if needed.",
      ),
    );
  const eligible = blockers.length === 0 && assessment.freeze !== undefined;
  const result = record.result;
  const intent = record.intent;
  return {
    ...summary,
    ...(lastBoundary ? { lastBoundary } : {}),
    ...(record.incompleteTail ? { incompleteTail: record.incompleteTail } : {}),
    auditGap: record.auditGap,
    ...(result?.sourceArtifactId
      ? { sourceArtifactId: result.sourceArtifactId }
      : assessment.freeze
        ? { sourceArtifactId: assessment.freeze.sourceArtifactId }
        : {}),
    ...(result?.installedArtifactId
      ? { installedArtifactId: result.installedArtifactId }
      : {}),
    ...(result?.evidence ? { evidence: result.evidence } : {}),
    ...(result?.error
      ? {
          error: {
            code: clean(result.error.code, 100),
            message: clean(result.error.message, 400),
          },
        }
      : {}),
    ...(intent ? { observed: assessment.observed } : {}),
    lock: view,
    retry: {
      eligible,
      actions: eligible ? ["install", "verify"] : [],
      blockers,
      ...(eligible && assessment.freeze ? { freeze: assessment.freeze } : {}),
    },
  };
}

/** Run ids are random UUIDs, never paths. */
export function assertRunId(value: string): string {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
      value,
    )
  )
    throw new ProjectError(
      "INVALID_RUN_ID",
      "A run is identified by its UUID, shown by `runs list`.",
      2,
    );
  return value;
}
