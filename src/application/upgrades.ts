import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { ProjectError, messageOf } from "../domain/errors.js";
import type {
  OperationEvent,
  OperationIntent,
  OperationResult,
  StepStatus,
} from "../operations/contracts.js";
import { RunJournal } from "../operations/journal.js";
import { acquireProjectLock } from "../operations/lock.js";
import { terminalSafe } from "../operations/sanitize.js";
import { OperationError } from "./execute.js";
import { readArtifactRecord } from "./artifact-record.js";
import {
  applyUpgrade,
  parseUpgradePlan,
  planUpgrade,
  type ApplyProgress,
  type UpgradePlan,
} from "../setup/upgrades.js";

export type UpgradeAudit = Extract<
  OperationIntent,
  { variant: "upgrade" }
>["audit"];

/**
 * The preview-free record kept in history: identities, explicit choices and
 * per-file action and hashes. The full review, with file text, stays in
 * memory and in the project's own recovery backup.
 */
export function upgradeAudit(plan: UpgradePlan): UpgradeAudit {
  return {
    reviewId: plan.id,
    project: plan.project,
    baseArtifactId: plan.baseline,
    targetArtifactId: plan.target,
    ...(plan.state ? { stateDigest: plan.state } : {}),
    keepLocal: plan.keepLocal,
    actions: plan.changes
      .filter((c) => c.action !== "keep" || plan.keepLocal.includes(c.path))
      .map((c) => ({
        path: c.path,
        action: c.action,
        ...(c.before ? { before: c.before } : {}),
        ...(c.after ? { after: c.after } : {}),
      })),
  };
}

const PREVIEW_LINES = 40;
const PREVIEW_COLUMNS = 160;
export interface DisplayText {
  lines: string[];
  /** True when terminal control sequences were removed from what is shown. */
  controlsRemoved: boolean;
  truncated: boolean;
}
const display = (text: string | null): DisplayText | null => {
  if (text === null) return null;
  const all = text.split(/\r?\n/);
  let controlsRemoved = false;
  const lines = all.slice(0, PREVIEW_LINES).map((line) => {
    const cleaned = terminalSafe(line);
    if (cleaned.changed) controlsRemoved = true;
    return cleaned.text.slice(0, PREVIEW_COLUMNS);
  });
  return { lines, controlsRemoved, truncated: all.length > PREVIEW_LINES };
};
export interface UpgradeRow {
  path: string;
  action: "write" | "remove" | "keep" | "conflict";
  /** Chosen explicitly with keep-local. */
  explicitKeep: boolean;
  /** The captured baseline's digest of this file, if the baseline had it. */
  base: string | null;
  /** The project's current bytes (local). */
  before: string | null;
  /** The target artifact's bytes. */
  after: string | null;
  /** Display copies only; the engine's review and digest hold the raw bytes. */
  preview?: {
    base: DisplayText | null;
    local: DisplayText | null;
    target: DisplayText | null;
  };
  note?: string;
}
export interface UpgradeReviewView {
  /** The complete engine review, applied exactly as shown. */
  plan: UpgradePlan;
  counts: Record<UpgradeRow["action"], number>;
  blockers: string[];
  conflicts: string[];
  /** Zero blockers and zero conflicts; the engine enforces this again at apply. */
  canApply: boolean;
  /** Everything that changes or was explicitly kept; unchanged files are only counted. */
  rows: UpgradeRow[];
  unchanged: number;
}

export function presentUpgrade(
  plan: UpgradePlan,
  baseline: ReadonlyMap<string, string> = new Map(),
): UpgradeReviewView {
  const counts = { write: 0, remove: 0, keep: 0, conflict: 0 };
  for (const c of plan.changes) counts[c.action]++;
  const conflicts = plan.changes
    .filter((c) => c.action === "conflict")
    .map((c) => c.path);
  const rows: UpgradeRow[] = plan.changes
    .filter((c) => c.action !== "keep" || plan.keepLocal.includes(c.path))
    .map((c) => ({
      path: c.path,
      action: c.action,
      explicitKeep: plan.keepLocal.includes(c.path),
      base: baseline.get(c.path) ?? null,
      before: c.before,
      after: c.after,
      ...(c.preview
        ? {
            preview: {
              base: display(c.preview.base),
              local: display(c.preview.local),
              target: display(c.preview.target),
            },
          }
        : {}),
      ...(c.reviewNote ? { note: terminalSafe(c.reviewNote).text } : {}),
    }));
  return {
    plan,
    counts,
    blockers: plan.blockers.map((b) => terminalSafe(b).text),
    conflicts,
    canApply: plan.blockers.length === 0 && conflicts.length === 0,
    rows,
    unchanged: counts.keep - rows.filter((r) => r.action === "keep").length,
  };
}

/**
 * Build a review (reads only; the project and the managed baseline are not
 * changed). Choosing keep-local files calls the engine again, so the digest
 * and the actions shown are always the engine's own.
 */
export async function reviewUpgrade(
  project: string,
  target: string,
  options: { cache?: string; keepLocal?: string[] } = {},
): Promise<UpgradeReviewView> {
  const plan = await planUpgrade(project, target, {
    ...(options.cache ? { cache: options.cache } : {}),
    ...(options.keepLocal ? { keepLocal: options.keepLocal } : {}),
  });
  // The baseline digests come from its cached record; the review's digest is untouched.
  const baseline = new Map<string, string>();
  try {
    const record = await readArtifactRecord(plan.baseline, options.cache);
    for (const file of record.files) baseline.set(file.path, file.sha256);
  } catch {
    /* The engine already read the baseline; hashes are display-only. */
  }
  return presentUpgrade(plan, baseline);
}

export interface UpgradeApplyResult {
  runId: string;
  project: string;
  backup: string;
  changed: string[];
  result: OperationResult;
}
export interface UpgradeHandle {
  readonly runId: string;
  /** Stops at the next safe file boundary; a second call has no further effect. */
  cancel(): void;
  readonly done: Promise<UpgradeApplyResult>;
}
export interface UpgradeOptions {
  cache?: string;
  signal?: AbortSignal;
  processSignals?: boolean;
  onProgress?: (progress: ApplyProgress) => void;
  onEvent?: (event: OperationEvent) => void;
}

/**
 * Apply a displayed review through the journaled operation. The project's
 * lease is taken first and held until the managed state has advanced; the
 * engine repeats every precondition. Cancellation stops between file actions
 * and nothing is rolled back.
 */
export function startUpgrade(
  raw: unknown,
  options: UpgradeOptions = {},
): UpgradeHandle {
  const input = parseUpgradePlan(raw);
  const runId = randomUUID();
  const controller = new AbortController();
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
    controller.abort();
  };
  const onSignal = () => cancel();
  if (options.processSignals) {
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
  }
  options.signal?.addEventListener("abort", cancel, { once: true });
  if (options.signal?.aborted) cancel();
  const release = () => {
    options.signal?.removeEventListener("abort", cancel);
    if (options.processSignals) {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
    }
  };
  let sequence = 0;
  const run = async (): Promise<UpgradeApplyResult> => {
    const project = await realpath(resolve(input.project)).catch(() => {
      throw new ProjectError(
        "INVALID_PROJECT",
        "The project folder is missing.",
      );
    });
    // The shared lease: refused, and left untouched, when anything holds it.
    const lock = await acquireProjectLock(project, runId);
    let journal: RunJournal | undefined;
    let failure: ProjectError | undefined;
    let applied: { backup: string; changed: string[] } | undefined;
    let backup: string | undefined;
    let outcome: "applied" | "partial" | "failed" = "failed";
    let lockWarning: string | undefined;
    const deliver = (event: OperationEvent | undefined) => {
      if (!event) return;
      try {
        options.onEvent?.(event);
      } catch {
        /* An observer can never change the outcome. */
      }
    };
    try {
      journal = await RunJournal.create({
        ...(options.cache ? { cache: options.cache } : {}),
        runId,
        intent: {
          schemaVersion: 1,
          kind: "operation-intent",
          variant: "upgrade",
          runId,
          createdAt: new Date().toISOString(),
          audit: upgradeAudit(input),
        },
      }).catch((error) => {
        throw new ProjectError(
          "JOURNAL_FAILED",
          `Cannot record this operation, so nothing was changed: ${messageOf(error)}`,
          1,
        );
      });
      deliver(
        await journal.append(
          {
            type: "operation.started",
            kind: "upgrade",
            runtime: {
              node: process.versions.node,
              npm: "0.0.0",
              platform: process.platform,
              arch: process.arch,
            },
          },
          ++sequence,
        ),
      );
      applied = await applyUpgrade(input, options.cache, {
        signal: controller.signal,
        lock,
        onProgress: (progress) => {
          backup = progress.backup;
          try {
            options.onProgress?.(progress);
          } catch {
            /* isolated */
          }
        },
      });
      outcome = "applied";
    } catch (error) {
      failure =
        error instanceof ProjectError
          ? error
          : new ProjectError("OPERATION_FAILED", messageOf(error), 1);
      const details = failure.details as
        { completed?: string[]; backup?: string } | undefined;
      if (failure.code === "UPGRADE_INTERRUPTED") {
        backup = details?.backup ?? backup;
        outcome = details?.completed?.length ? "partial" : "failed";
      }
    } finally {
      const released = await lock.release().catch((error) => ({
        released: false,
        reason: messageOf(error),
      }));
      if (!released.released)
        lockWarning = `Operation lock was not removed: ${released.reason ?? "unknown"}`;
    }
    if (!journal) throw failure!;
    const status: StepStatus = {
      source: outcome === "applied" ? "published" : "failed",
      install: "not-requested",
      verification: "not-requested",
    };
    const result: OperationResult = {
      schemaVersion: 1,
      kind: "operation-result",
      variant: "upgrade",
      runId,
      finishedAt: new Date().toISOString(),
      cancelled,
      status,
      project,
      retained: [
        { role: "project", path: project },
        ...(backup ? [{ role: "upgrade-backup" as const, path: backup }] : []),
      ],
      ...(failure
        ? {
            error: {
              code: failure.code.slice(0, 100),
              message: failure.message.slice(0, 4000),
            },
          }
        : {}),
      warnings: [
        "Source files were updated. Dependencies were not reinstalled and nothing was migrated or verified.",
        ...(lockWarning ? [lockWarning] : []),
      ],
    };
    try {
      deliver(
        await journal.append(
          {
            type: "upgrade.finished",
            reviewId: input.id,
            outcome,
          },
          ++sequence,
        ),
      );
      const written = await journal.writeResult(result);
      deliver(
        await journal.append(
          {
            type: "operation.finished",
            status,
            resultDigest: written.sha256,
            cancelled,
          },
          ++sequence,
        ),
      );
    } catch {
      /* An audit gap; the engine's outcome below stands. */
    }
    await journal.close();
    if (failure) {
      throw new OperationError(failure, runId);
    }
    return {
      runId,
      project,
      backup: applied!.backup,
      changed: applied!.changed,
      result,
    };
  };
  const done = run().finally(release);
  done.catch(() => undefined);
  return { runId, cancel, done };
}

export async function applyUpgradeOperation(
  plan: unknown,
  options: UpgradeOptions = {},
): Promise<UpgradeApplyResult> {
  return startUpgrade(plan, options).done;
}
