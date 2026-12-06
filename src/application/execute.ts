import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { ProjectError, messageOf } from "../domain/errors.js";
import type { IntentDraft } from "./intent.js";
import { assertReviewCurrent, type ExecutionReview } from "./review.js";
import type { Recommendation } from "../domain/recommend.js";
import { acquireProjectLock, type ProjectLock } from "../operations/lock.js";
import {
  type EventBody,
  type OperationEvent,
  type OperationIntent,
  type OperationResult,
  type PhaseId,
  type StepStatus,
} from "../operations/contracts.js";
import { RunJournal } from "../operations/journal.js";
import { redactDeep } from "../operations/sanitize.js";
import {
  loadVerificationEnv,
  type VerificationEnv,
} from "../operations/verification-env.js";
import { materialize } from "../setup/adapters.js";
import { publishArtifact } from "../setup/artifacts.js";
import { cacheDirectory } from "../setup/cache.js";
import {
  parsePlan,
  type Runtime,
  type SetupPlan,
  type SourceArtifact,
} from "../setup/contracts.js";
import { planRecommendation } from "../setup/planner.js";
import {
  runtimeIdentity,
  runtimeOf,
  type NpmIdentity,
  sanitizeLog,
  type PhaseResult,
  type RunnerOptions,
} from "../setup/runner.js";
import { installProject, verifyProject } from "../setup/verify.js";
import { PhaseRecorder } from "./phase-recorder.js";

export interface GenerateSettings {
  /** Existing parent directory; defaults to the working directory. */
  output?: string;
  cache?: string;
  npmCache?: string;
  install?: boolean;
  /** Implies install; runs the real checks, build and applicable probes. */
  verify?: boolean;
  offline?: boolean;
  /** An explicit disposable database environment file; requires `verify`. */
  databaseEnv?: string;
}
/** Generation settings for exactly what the draft requests (verify implies install). */
export function generateSettingsFrom(draft: IntentDraft): GenerateSettings {
  const { execution } = draft;
  return {
    ...(execution.output ? { output: execution.output } : {}),
    ...(execution.cache ? { cache: execution.cache } : {}),
    ...(execution.npmCache ? { npmCache: execution.npmCache } : {}),
    install: execution.install,
    verify: execution.verify,
    offline: draft.offline,
    ...(execution.databaseEnv ? { databaseEnv: execution.databaseEnv } : {}),
  };
}
export interface ExecuteOptions {
  /**
   * The review the person saw. Everything it binds (plan, settings, checked
   * npm/Node identity, verification file) is validated before any effect, and
   * a difference is an error that requires a new review.
   */
  review?: ExecutionReview;
  /** An external cancellation request, treated like cancel(). */
  signal?: AbortSignal;
  /** Register SIGINT/SIGTERM for this operation only; listeners are always removed. */
  processSignals?: boolean;
  /** Presentation observer. It receives bounded immutable events and cannot affect the outcome. */
  onEvent?: (event: OperationEvent) => void;
  /** Legacy per-phase observer, preserved alongside onEvent. */
  onPhase?: (result: PhaseResult) => void;
  /** Receives the live journal; for failure-injection tests and inspection tooling. */
  onJournal?: (journal: RunJournal) => void;
}
export interface GenerateResult {
  created: string;
  /** The installed artifact when dependencies were installed, otherwise the source artifact. */
  artifact: string;
  artifactPath: string;
  installed: boolean;
  recommendation: Recommendation;
  runId: string;
  /** Present when verification ran; unique to this attempt. */
  evidencePath?: string;
  evidenceSha256?: string;
  /** True when the terminal record could not be completed; engine state is still reported. */
  auditGap?: true;
  result: OperationResult;
}
export interface OperationHandle {
  readonly runId: string;
  /** First call requests orderly shutdown; a repeat requests immediate child termination. */
  cancel(): void;
  readonly done: Promise<GenerateResult>;
}

/** A failure that keeps its code, exit code and details and names the run that recorded it. */
export class OperationError extends ProjectError {
  constructor(
    source: ProjectError,
    readonly runId: string | undefined,
  ) {
    super(source.code, source.message, source.exitCode, source.details);
    this.name = "OperationError";
    this.cause = source;
  }
}

const sha = (data: Buffer | string): string =>
  createHash("sha256").update(data).digest("hex");

const asProjectError = (error: unknown): ProjectError =>
  error instanceof ProjectError
    ? error
    : new ProjectError("OPERATION_FAILED", messageOf(error), 1);

export function startGenerate(
  input: SetupPlan,
  settings: GenerateSettings,
  options: ExecuteOptions = {},
): OperationHandle {
  const runId = randomUUID();
  const controller = new AbortController();
  const force = new AbortController();
  let cancelOrigin: "user" | "signal" | "journal" | undefined;
  let journal: RunJournal | undefined;
  let nextSequence = 0;
  const sequence = () => ++nextSequence;
  let planId: string | undefined;
  const pendingRecords: Promise<unknown>[] = [];
  let journalError: unknown;
  const warnings: string[] = [];
  let observerFailures = 0;

  const recordCancelling = (
    origin: "user" | "signal" | "journal",
    status: "requested" | "forced",
  ) => {
    if (!journal) return;
    pendingRecords.push(
      journal
        .append({ type: "operation.cancelling", origin, status }, sequence())
        .then((event) => event && deliver(event))
        .catch((error) => failJournal(error)),
    );
  };
  const cancel = (origin: "user" | "signal" | "journal" = "user") => {
    if (!controller.signal.aborted) {
      cancelOrigin = origin;
      controller.abort();
      recordCancelling(origin, "requested");
    } else if (!force.signal.aborted) {
      force.abort();
      recordCancelling(origin, "forced");
    }
  };
  const failJournal = (error: unknown) => {
    if (journalError) return;
    journalError = error;
    cancel("journal");
  };
  const deliver = (event: OperationEvent) => {
    try {
      options.onEvent?.(event);
    } catch {
      // An observer can never change the outcome or corrupt state.
      if (observerFailures++ === 0)
        void journal
          ?.append(
            {
              type: "operation.warning",
              code: "observer-failed",
              detail: "A presentation observer threw; it was isolated.",
            },
            sequence(),
          )
          .catch(() => undefined);
    }
  };
  const append = async (
    body: EventBody,
  ): Promise<OperationEvent | undefined> => {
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
      failJournal(error);
      throw new ProjectError(
        "JOURNAL_FAILED",
        `Cannot record operation history: ${messageOf(error)}`,
        1,
      );
    }
  };

  // Registered synchronously, before any await, so no window has a default handler.
  const onSignal = () => cancel("signal");
  if (options.processSignals) {
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
  }
  const onExternal = () => cancel("user");
  options.signal?.addEventListener("abort", onExternal, { once: true });
  if (options.signal?.aborted) cancel("user");
  const release = () => {
    options.signal?.removeEventListener("abort", onExternal);
    if (options.processSignals) {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
    }
  };

  const run = async (): Promise<GenerateResult> => {
    const plan = parsePlan(input);
    planId = plan.id;
    const install = Boolean(settings.install || settings.verify);
    const verify = Boolean(settings.verify);
    // Validation shared by every entry point, before anything is recorded or created.
    let verificationEnv: VerificationEnv | undefined;
    let identity: { npm: NpmIdentity; runtime: Runtime };
    if (options.review) {
      // The reviewed bindings are re-checked against the world as it is now.
      const checked = await assertReviewCurrent(options.review, plan, settings);
      verificationEnv = checked.verificationEnv;
      identity = { npm: checked.npm, runtime: runtimeOf(checked.npm) };
    } else {
      await realpath(resolve(settings.output ?? ".")).catch(() => {
        throw new ProjectError("INVALID_OUTPUT", "Output parent must exist.");
      });
      if (settings.databaseEnv) {
        if (!verify)
          throw new ProjectError(
            "VERIFY_REQUIRED",
            "--database-env requires --verify (or catalog probe).",
          );
        verificationEnv = await loadVerificationEnv(settings.databaseEnv);
      }
      identity = await runtimeIdentity();
    }
    const parent = await realpath(resolve(settings.output ?? "."));
    const destination = join(parent, plan.profile.name);
    if (await lstat(destination).catch(() => undefined))
      throw new ProjectError(
        "TARGET_EXISTS",
        `Destination already exists: ${destination}. Existing files are preserved.`,
      );
    const secrets = verificationEnv
      ? Object.values(verificationEnv.values)
      : [];
    const intent: OperationIntent = {
      schemaVersion: 1,
      kind: "operation-intent",
      variant: "generate",
      runId,
      createdAt: new Date().toISOString(),
      planId: plan.id,
      recipe: plan.recipe,
      adapter: plan.adapter,
      target: { parent, name: plan.profile.name },
      install,
      verify,
      offline: Boolean(settings.offline),
      cache: cacheDirectory(settings.cache),
      ...(settings.npmCache ? { npmCache: resolve(settings.npmCache) } : {}),
      npm: identity.npm,
      runtime: identity.runtime,
      ...(verificationEnv
        ? { verificationEnv: verificationEnv.reference }
        : {}),
    };

    const status: StepStatus = {
      source: "not-started",
      install: install ? "not-started" : "not-requested",
      verification: verify ? "not-started" : "not-requested",
    };
    const retained: OperationResult["retained"] = [];
    const phases: PhaseResult[] = [];
    const recorder = new PhaseRecorder({
      runId,
      planId: () => planId,
      secrets,
      journal: () => journal!,
      deliver,
      sequence,
      append,
      retained,
    });
    let created: string | undefined;
    let sourceArtifact: SourceArtifact | undefined;
    let finalArtifact: SourceArtifact | undefined;
    let evidenceRef: { path: string; sha256: string } | undefined;
    let failure: ProjectError | undefined;
    let lock: ProjectLock | undefined;
    let lockWarning: string | undefined;

    try {
      try {
        journal = await RunJournal.create({
          cache: settings.cache,
          runId,
          intent,
        });
      } catch (error) {
        throw new ProjectError(
          "JOURNAL_FAILED",
          `Cannot record this operation, so nothing was changed: ${messageOf(error)}`,
          1,
        );
      }
      options.onJournal?.(journal);
      if (controller.signal.aborted)
        recordCancelling(cancelOrigin ?? "user", "requested");
      // The required start boundary precedes every creator, publication and install effect.
      await append({
        type: "operation.started",
        kind: "generate",
        runtime: identity.runtime,
        install,
        verify,
      });

      const gates = recorder.gates;
      const settingsForRunner: RunnerOptions = {
        ...(settings.cache ? { cache: settings.cache } : {}),
        ...(settings.npmCache ? { npmCache: settings.npmCache } : {}),
        offline: Boolean(settings.offline),
        npm: identity.npm,
        signal: controller.signal,
        forceSignal: force.signal,
        secrets,
        gates,
        ...(verificationEnv ? { verificationEnv: verificationEnv.values } : {}),
        onEvent: recorder.onRunnerEvent,
        onPhase: (result) => {
          phases.push(result);
          try {
            options.onPhase?.(result);
          } catch {
            /* isolated */
          }
        },
      };
      /** Code-owned orchestration phases use the same awaited gates as child processes. */
      const orchestrate = async <T>(
        phase: PhaseId,
        work: () => Promise<T>,
      ): Promise<T> => {
        await gates.beforePhase!(phase);
        const started = performance.now();
        let outcome: PhaseResult["status"] = "failed";
        try {
          const value = await work();
          outcome = "passed";
          return value;
        } catch (error) {
          outcome = controller.signal.aborted ? "cancelled" : "failed";
          throw error;
        } finally {
          await gates.afterPhase!({
            phase,
            argv: [],
            status: outcome,
            durationMs: Math.round(performance.now() - started),
            exitCode: outcome === "passed" ? 0 : null,
            output: "",
          });
        }
      };

      const result = await materialize(plan, settingsForRunner);
      sourceArtifact = result.artifact;
      if (controller.signal.aborted)
        throw new ProjectError("CANCELLED", "Setup cancelled.", 130);
      try {
        created = await orchestrate("publication", () =>
          publishArtifact(result.artifact, result.files, {
            output: settings.output,
            signal: controller.signal,
          }),
        );
      } catch (error) {
        status.source = "failed";
        const leftovers = (error as ProjectError).details as
          { leftovers?: string[] } | undefined;
        for (const path of leftovers?.leftovers ?? [])
          retained.push({ role: "foreign-leftover", path });
        throw error;
      }
      // Source is ready only once the completion manifest is read back and matches.
      const manifestBytes = await readFile(join(created, "project-maker.json"));
      const manifest = JSON.parse(manifestBytes.toString("utf8")) as {
        artifact?: string;
        sourceReady?: boolean;
      };
      if (
        manifest.artifact !== result.artifact.id ||
        manifest.sourceReady !== true
      ) {
        status.source = "failed";
        throw new ProjectError(
          "MANIFEST_INVALID",
          `The completion manifest does not match the published source. Inspect ${created}.`,
          1,
        );
      }
      status.source = "published";
      retained.push({ role: "project", path: created });
      await append({
        type: "source.published",
        target: created,
        artifactId: result.artifact.id,
        manifestDigest: sha(manifestBytes),
      });

      finalArtifact = result.artifact;
      if (install) {
        // The lease is held for all install/check work and always released.
        lock = await acquireProjectLock(created, runId);
        try {
          status.install = "failed";
          finalArtifact = await installProject(
            result.artifact,
            result.files,
            created,
            settingsForRunner,
          );
          status.install = "completed";
          if (!finalArtifact.lockDigest)
            throw new ProjectError(
              "INVALID_LOCK",
              "No dependency lock was captured.",
              1,
            );
          await append({
            type: "lock.captured",
            installedArtifactId: finalArtifact.id,
            lockDigest: finalArtifact.lockDigest,
          });
          if (verify) {
            status.verification = "failed";
            const evidence = redactDeep(
              await verifyProject(
                finalArtifact,
                created,
                settingsForRunner,
                phases,
              ),
              secrets,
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
                `Verification failed; project remains at ${created}.`,
                1,
                { evidence, evidencePath: evidenceRef.path },
              );
          }
        } finally {
          const released = await lock.release().catch((error) => ({
            released: false,
            reason: messageOf(error),
          }));
          if (!released.released)
            lockWarning = `Operation lock was not removed: ${released.reason ?? "unknown"}`;
          lock = undefined;
        }
      }
    } catch (error) {
      failure = asProjectError(error);
    }

    // ---- terminal record: result.json first, then operation.finished ----
    let auditGap = false;
    let finalResult: OperationResult | undefined;
    let resultRef: { sha256: string } | undefined;
    if (journalError && !failure?.code.startsWith("JOURNAL"))
      failure = new ProjectError(
        "JOURNAL_FAILED",
        `Operation history could not be recorded${failure ? ` (while handling: ${failure.message})` : ""}: ${messageOf(journalError)}`,
        1,
      );
    const cleanFailure = failure
      ? new ProjectError(
          failure.code,
          sanitizeLog(failure.message, secrets),
          failure.exitCode,
          redactDeep(failure.details, secrets),
        )
      : undefined;
    if (journal) {
      await Promise.allSettled(pendingRecords);
      await recorder.settle();
      const notes: string[] = [...warnings];
      if (lockWarning) notes.push(lockWarning);
      if (journal.truncated)
        notes.push(
          "Operation output exceeded its log limit and was truncated.",
        );
      if (recorder.droppedLines)
        notes.push(
          `${recorder.droppedLines} output lines were not persisted under load.`,
        );
      if (recorder.longLines)
        notes.push(`${recorder.longLines} overlong output lines were dropped.`);
      const operationResult: OperationResult = {
        schemaVersion: 1,
        kind: "operation-result",
        variant: "generate",
        runId,
        planId: plan.id,
        finishedAt: new Date().toISOString(),
        cancelled: controller.signal.aborted,
        status,
        ...(created ? { project: created } : {}),
        ...(sourceArtifact ? { sourceArtifactId: sourceArtifact.id } : {}),
        ...(finalArtifact && finalArtifact !== sourceArtifact
          ? { installedArtifactId: finalArtifact.id }
          : {}),
        ...(evidenceRef ? { evidence: evidenceRef } : {}),
        retained: retained.slice(0, 100),
        ...(cleanFailure
          ? {
              error: {
                code: cleanFailure.code.slice(0, 100),
                message: cleanFailure.message.slice(0, 4000),
              },
            }
          : {}),
        warnings: notes.slice(0, 20).map((n) => n.slice(0, 500)),
      };
      finalResult = redactDeep(operationResult, secrets);
      try {
        resultRef = await journal.writeResult(finalResult);
        // Direct journal write: the failed-journal guard must not stop the closing record.
        const finished = await journal.append(
          {
            type: "operation.finished",
            status,
            resultDigest: resultRef.sha256,
            cancelled: controller.signal.aborted,
          },
          sequence(),
        );
        if (finished) deliver(finished);
      } catch {
        auditGap = true;
      }
      await journal.close();
    }
    if (cleanFailure)
      throw new OperationError(cleanFailure, journal ? runId : undefined);
    const artifact = finalArtifact!;
    return {
      created: created!,
      artifact: artifact.id,
      artifactPath: join(
        cacheDirectory(settings.cache),
        `artifact-${artifact.id}.json`,
      ),
      installed: install,
      recommendation: planRecommendation(plan),
      runId,
      ...(evidenceRef
        ? { evidencePath: evidenceRef.path, evidenceSha256: evidenceRef.sha256 }
        : {}),
      ...(auditGap ? { auditGap: true as const } : {}),
      result: finalResult!,
    };
  };
  const done = run().finally(release);
  // A rejection before the caller attaches must not be reported as unhandled.
  done.catch(() => undefined);
  return { runId, cancel: () => cancel("user"), done };
}

export function executeGenerate(
  plan: SetupPlan,
  settings: GenerateSettings,
  options: ExecuteOptions = {},
): Promise<GenerateResult> {
  return startGenerate(plan, settings, options).done;
}
