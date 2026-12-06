import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { z } from "zod";
import { ProjectError, messageOf } from "../domain/errors.js";
import { canonicalJson, digest } from "../domain/json.js";
import type {
  EventBody,
  OperationEvent,
  OperationResult,
  StepStatus,
} from "../operations/contracts.js";
import { runIdSchema } from "../operations/contracts.js";
import { RunJournal, readRun } from "../operations/journal.js";
import { acquireProjectLock, type ProjectLock } from "../operations/lock.js";
import { redactDeep } from "../operations/sanitize.js";
import { loadArtifact } from "../setup/artifacts.js";
import { cacheDirectory } from "../setup/cache.js";
import { runtimeSchema, type SourceArtifact } from "../setup/contracts.js";
import {
  fingerprintNpm,
  npmIdentity,
  runtimeOf,
  type NpmFingerprint,
  type PhaseResult,
  type RunnerOptions,
} from "../setup/runner.js";
import {
  installProject,
  unobservedStages,
  verifyProject,
} from "../setup/verify.js";
import { planRecommendation } from "../setup/planner.js";
import { OperationError, type OperationHandle } from "./execute.js";
import { PhaseRecorder } from "./phase-recorder.js";
import {
  assessProject,
  assertRunId,
  inspectRun,
  type RetryFreeze,
} from "./runs.js";
import { readArtifactRecord } from "./artifact-record.js";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const retryReviewSchema = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal("retry-review"),
  id: hash,
  runId: runIdSchema,
  freeze: z.strictObject({
    runId: runIdSchema,
    project: z.string().min(1).max(4096),
    sourceArtifactId: hash,
    manifestSha256: hash,
    stateSha256: hash.nullable(),
    lockSha256: hash.nullable(),
    installedArtifactId: hash.nullable(),
    disposition: z.enum(["captured-lock", "no-lock"]),
    generatorVersion: z.string().max(40),
  }),
  /** Verify implies install; install is always part of a retry. */
  install: z.literal(true),
  verify: z.boolean(),
  offline: z.boolean(),
  cache: z.string().min(1).max(4096),
  npmCache: z.string().min(1).max(4096).optional(),
  npm: z.strictObject({
    path: z.string().min(1).max(4096),
    version: z.string().max(40),
    entrypointSha256: hash,
  }),
  runtime: runtimeSchema,
  /** What this retry will and will not do, in plain text. */
  disclosures: z.array(z.string().max(400)).max(12),
});
export type RetryReview = z.infer<typeof retryReviewSchema>;
const reviewId = (review: Omit<RetryReview, "id">): string =>
  digest(canonicalJson(review));

export interface RetrySettings {
  cache?: string;
  npmCache?: string;
  offline?: boolean;
  /** Install is implied; only `verify` adds work. */
  verify?: boolean;
  /** When given, must name the same project the run created. */
  project?: string;
}

/**
 * Review a retry without executing anything. Refused unless the run's source
 * is provably complete and unchanged and no lock, foreign lock file or
 * changed managed state stands in the way.
 */
export async function reviewRetry(
  runId: string,
  settings: RetrySettings = {},
): Promise<RetryReview> {
  assertRunId(runId);
  const inspection = await inspectRun(settings.cache, runId);
  if (!inspection.retry.eligible || !inspection.retry.freeze)
    throw new ProjectError(
      "RETRY_BLOCKED",
      `This run cannot be retried: ${inspection.retry.blockers.map((b) => `${b.code} (${b.message})`).join("; ") || "no proof of a completed source"}`,
      1,
      { blockers: inspection.retry.blockers },
    );
  const freeze = inspection.retry.freeze;
  if (settings.project) {
    const named = await realpath(settings.project).catch(() => undefined);
    if (named !== freeze.project)
      throw new ProjectError(
        "PROJECT_MISMATCH",
        `--project does not name the project this run created (${freeze.project}).`,
        2,
      );
  }
  const npm = await fingerprintNpm(await npmIdentity());
  const verify = Boolean(settings.verify);
  const artifact = await readArtifactRecord(
    freeze.sourceArtifactId,
    settings.cache,
  );
  const limits = unobservedStages({
    app: artifact.plan.profile.app,
    storage: planRecommendation(artifact.plan).storage,
  }).filter((l) => l.status === "unavailable");
  const body: Omit<RetryReview, "id"> = {
    schemaVersion: 1,
    kind: "retry-review",
    runId,
    freeze,
    install: true,
    verify,
    offline: Boolean(settings.offline),
    cache: cacheDirectory(settings.cache),
    ...(settings.npmCache ? { npmCache: settings.npmCache } : {}),
    npm,
    runtime: runtimeOf(npm),
    disclosures: [
      freeze.disposition === "captured-lock"
        ? "Runs npm ci with the captured dependency lock; the lock is not refreshed."
        : "No dependency lock was captured. Runs npm install, which resolves transitive dependencies anew and captures the new lock.",
      ...(verify
        ? [
            "Verification implies installation and runs checks, build and applicable probes against the installed result.",
            ...(limits.length
              ? [`Not verified here: ${limits.map((l) => l.stage).join(", ")}.`]
              : []),
          ]
        : ["Installation only; no checks are run."]),
      "The official creator, source publication and migrations are never re-run. Your source files are compared first and left as they are.",
      "A new run id and its own evidence record are created; the earlier run is not changed.",
    ],
  };
  return retryReviewSchema.parse({ ...body, id: reviewId(body) });
}
function assertReviewIntegrity(input: unknown): RetryReview {
  const review = retryReviewSchema.safeParse(input);
  if (!review.success)
    throw new ProjectError(
      "REVIEW_INVALID",
      "The retry review is not valid.",
      1,
    );
  const { id, ...rest } = review.data;
  if (id !== reviewId(rest))
    throw new ProjectError(
      "REVIEW_INVALID",
      "The retry review was altered.",
      1,
    );
  return review.data;
}

export interface RetryResult {
  runId: string;
  originalRunId: string;
  project: string;
  status: StepStatus;
  installedArtifactId?: string;
  evidencePath?: string;
  result: OperationResult;
}
export interface RetryHandle extends Omit<OperationHandle, "done"> {
  readonly done: Promise<RetryResult>;
}
export interface RetryOptions {
  signal?: AbortSignal;
  processSignals?: boolean;
  onEvent?: (event: OperationEvent) => void;
}

/**
 * Run the reviewed install (and optionally verification) under the project's
 * exclusive lease. Everything the review froze is compared again after the
 * lease is held; any difference stops before a journal or process exists.
 */
export function startRetry(
  input: RetryReview,
  options: RetryOptions = {},
): RetryHandle {
  const runId = randomUUID();
  const controller = new AbortController();
  const force = new AbortController();
  let nextSequence = 0;
  const sequence = () => ++nextSequence;
  let journal: RunJournal | undefined;
  let journalError: unknown;
  const cancel = () => {
    if (!controller.signal.aborted) {
      controller.abort();
    } else if (!force.signal.aborted) force.abort();
  };
  const onSignal = () => cancel();
  if (options.processSignals) {
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
  }
  const onExternal = () => cancel();
  options.signal?.addEventListener("abort", onExternal, { once: true });
  if (options.signal?.aborted) cancel();
  const release = () => {
    options.signal?.removeEventListener("abort", onExternal);
    if (options.processSignals) {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
    }
  };
  const deliver = (event: OperationEvent) => {
    try {
      options.onEvent?.(event);
    } catch {
      /* An observer can never change the outcome. */
    }
  };
  const append = async (body: EventBody) => {
    if (!journal) throw new ProjectError("JOURNAL_FAILED", "No journal.");
    if (journalError)
      throw new ProjectError(
        "JOURNAL_FAILED",
        "The operation journal failed.",
        1,
      );
    try {
      const event = await journal.append(body, sequence());
      if (event) deliver(event);
      return event;
    } catch (error) {
      journalError = error;
      cancel();
      throw new ProjectError(
        "JOURNAL_FAILED",
        `Cannot record operation history: ${messageOf(error)}`,
        1,
      );
    }
  };

  const run = async (): Promise<RetryResult> => {
    const review = assertReviewIntegrity(input);
    const { freeze } = review;
    const cache = review.cache;
    // The same tool must run as was reviewed.
    const npm: NpmFingerprint = await fingerprintNpm(await npmIdentity());
    if (
      npm.path !== review.npm.path ||
      npm.version !== review.npm.version ||
      npm.entrypointSha256 !== review.npm.entrypointSha256
    )
      throw new ProjectError(
        "RUNTIME_CHANGED",
        "npm changed since this retry was reviewed. Review it again.",
        1,
      );
    // The shared lease: refused, and left untouched, if anything holds it.
    const lock: ProjectLock = await acquireProjectLock(freeze.project, runId);
    let lockWarning: string | undefined;
    const retained: OperationResult["retained"] = [];
    const phases: PhaseResult[] = [];
    const status: StepStatus = {
      source: "published",
      install: "not-started",
      verification: review.verify ? "not-started" : "not-requested",
    };
    let failure: ProjectError | undefined;
    let installed: SourceArtifact | undefined;
    let evidenceRef: { path: string; sha256: string } | undefined;
    let recorder: PhaseRecorder | undefined;
    try {
      // Authoritative comparison, now that no other operation can start.
      const record = await readRun(cache, review.runId);
      const current = await assessProject(cache, record);
      const changed = (a: RetryFreeze | undefined) =>
        !a || canonicalJson(a) !== canonicalJson(freeze);
      if (current.blockers.length || changed(current.freeze))
        throw new ProjectError(
          "REVIEW_CHANGED",
          `The project no longer matches what was reviewed${current.blockers.length ? `: ${current.blockers.map((b) => b.code).join(", ")}` : ""}. Nothing was changed.`,
          1,
          { blockers: current.blockers },
        );
      const { artifact, files } = await loadArtifact(
        freeze.sourceArtifactId,
        cache,
      );
      journal = await RunJournal.create({
        cache,
        runId,
        intent: {
          schemaVersion: 1,
          kind: "operation-intent",
          variant: "retry",
          runId,
          createdAt: new Date().toISOString(),
          originalRunId: review.runId,
          target: freeze.project,
          artifactId: freeze.sourceArtifactId,
          install: true,
          verify: review.verify,
        },
      }).catch((error) => {
        throw new ProjectError(
          "JOURNAL_FAILED",
          `Cannot record this operation, so nothing was changed: ${messageOf(error)}`,
          1,
        );
      });
      recorder = new PhaseRecorder({
        runId,
        planId: () => undefined,
        secrets: [],
        journal: () => journal!,
        deliver,
        sequence,
        append,
        retained,
      });
      const runner: RunnerOptions = {
        cache,
        ...(review.npmCache ? { npmCache: review.npmCache } : {}),
        offline: review.offline,
        npm,
        signal: controller.signal,
        forceSignal: force.signal,
        gates: recorder.gates,
        onEvent: recorder.onRunnerEvent,
        onPhase: (result) => phases.push(result),
      };
      await append({
        type: "operation.started",
        kind: "retry",
        runtime: review.runtime,
        install: true,
        verify: review.verify,
      });
      if (controller.signal.aborted)
        throw new ProjectError("CANCELLED", "Retry cancelled.", 130);
      status.install = "failed";
      installed = await installProject(
        artifact,
        files,
        freeze.project,
        runner,
        freeze.disposition === "captured-lock",
      );
      status.install = "completed";
      if (!installed.lockDigest)
        throw new ProjectError(
          "INVALID_LOCK",
          "No dependency lock was captured.",
          1,
        );
      await append({
        type: "lock.captured",
        installedArtifactId: installed.id,
        lockDigest: installed.lockDigest,
      });
      if (review.verify) {
        status.verification = "failed";
        const evidence = await verifyProject(
          installed,
          freeze.project,
          runner,
          phases,
        );
        evidenceRef = await journal.writeEvidence(evidence);
        const failed = evidence.results.some((r) => r.status === "failed");
        status.verification = failed
          ? "failed"
          : evidence.results.some((r) => r.status === "unavailable")
            ? "incomplete"
            : "passed";
        if (failed)
          throw new ProjectError(
            "VERIFICATION_FAILED",
            `Verification failed; the project remains at ${freeze.project}.`,
            1,
            { evidencePath: evidenceRef.path },
          );
      }
    } catch (error) {
      failure =
        error instanceof ProjectError
          ? error
          : new ProjectError("OPERATION_FAILED", messageOf(error), 1);
    } finally {
      const released = await lock.release().catch((error) => ({
        released: false,
        reason: messageOf(error),
      }));
      if (!released.released)
        lockWarning = `Operation lock was not removed: ${released.reason ?? "unknown"}`;
    }
    if (!journal) {
      // Refused before any record existed: nothing was created.
      throw failure!;
    }
    await recorder?.settle();
    const warnings = [
      ...(lockWarning ? [lockWarning] : []),
      ...(journal.truncated
        ? ["Operation output exceeded its log limit and was truncated."]
        : []),
    ];
    if (journalError && !failure?.code.startsWith("JOURNAL"))
      failure = new ProjectError(
        "JOURNAL_FAILED",
        `Operation history could not be recorded: ${messageOf(journalError)}`,
        1,
      );
    const clean = failure
      ? new ProjectError(
          failure.code,
          failure.message,
          failure.exitCode,
          redactDeep(failure.details, []),
        )
      : undefined;
    const result: OperationResult = {
      schemaVersion: 1,
      kind: "operation-result",
      variant: "retry",
      runId,
      finishedAt: new Date().toISOString(),
      cancelled: controller.signal.aborted,
      status,
      project: freeze.project,
      sourceArtifactId: freeze.sourceArtifactId,
      ...(installed ? { installedArtifactId: installed.id } : {}),
      ...(evidenceRef ? { evidence: evidenceRef } : {}),
      retained: [{ role: "project", path: freeze.project }],
      ...(clean
        ? {
            error: {
              code: clean.code.slice(0, 100),
              message: clean.message.slice(0, 4000),
            },
          }
        : {}),
      warnings: warnings.slice(0, 20).map((w) => w.slice(0, 500)),
    };
    try {
      const written = await journal.writeResult(result);
      await journal.append(
        {
          type: "operation.finished",
          status,
          resultDigest: written.sha256,
          cancelled: controller.signal.aborted,
        },
        sequence(),
      );
    } catch {
      /* An audit gap; the engine's outcome below stands. */
    }
    await journal.close();
    if (clean) throw new OperationError(clean, runId);
    return {
      runId,
      originalRunId: review.runId,
      project: freeze.project,
      status,
      ...(installed ? { installedArtifactId: installed.id } : {}),
      ...(evidenceRef ? { evidencePath: evidenceRef.path } : {}),
      result,
    };
  };
  const done = run().finally(release);
  done.catch(() => undefined);
  return { runId, cancel, done };
}

export function executeRetry(
  review: RetryReview,
  options: RetryOptions = {},
): Promise<RetryResult> {
  return startRetry(review, options).done;
}
