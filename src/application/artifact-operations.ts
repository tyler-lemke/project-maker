import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { ProjectError, messageOf } from "../domain/errors.js";
import type {
  EventBody,
  OperationIntent,
  OperationResult,
} from "../operations/contracts.js";
import { RunJournal } from "../operations/journal.js";
import {
  exportArtifact,
  loadArtifact,
  publishArtifact,
} from "../setup/artifacts.js";
import { OperationError } from "./execute.js";

export interface ArtifactOperationSettings {
  cache?: string;
}
interface Recorded {
  runId: string;
  path: string;
  artifactId: string;
  lockCaptured: boolean;
}

/**
 * Replay and export create exclusive new destinations through the existing
 * mechanics and record their own completion events. They never claim
 * `source.published`, install anything or take the project lease.
 */
async function recorded(
  variant: "replay" | "export",
  settings: ArtifactOperationSettings,
  describe: () => Promise<{
    artifactId: string;
    lockCaptured: boolean;
    intent: (runId: string) => OperationIntent;
    run: () => Promise<string>;
    completed: (path: string) => EventBody;
  }>,
): Promise<Recorded> {
  const runId = randomUUID();
  const plan = await describe();
  let journal: RunJournal;
  try {
    journal = await RunJournal.create({
      cache: settings.cache,
      runId,
      intent: plan.intent(runId),
    });
  } catch (error) {
    throw new OperationError(
      new ProjectError(
        "JOURNAL_FAILED",
        `Cannot record this operation, so nothing was changed: ${messageOf(error)}`,
        1,
      ),
      undefined,
    );
  }
  let sequence = 0;
  let path: string | undefined;
  let failure: ProjectError | undefined;
  try {
    await journal.append(
      {
        type: "operation.started",
        kind: variant,
        runtime: {
          node: process.versions.node,
          npm: "0.0.0",
          platform: process.platform,
          arch: process.arch,
        },
      },
      ++sequence,
    );
    path = await plan.run();
    await journal.append(plan.completed(path), ++sequence);
  } catch (error) {
    failure =
      error instanceof ProjectError
        ? error
        : new ProjectError("OPERATION_FAILED", messageOf(error), 1);
  }
  const status = {
    source: path && !failure ? ("published" as const) : ("failed" as const),
    install: "not-requested" as const,
    verification: "not-requested" as const,
  };
  const result: OperationResult = {
    schemaVersion: 1,
    kind: "operation-result",
    variant,
    runId,
    finishedAt: new Date().toISOString(),
    cancelled: false,
    status,
    ...(path && !failure ? { project: path } : {}),
    sourceArtifactId: plan.artifactId,
    retained: [],
    ...(failure
      ? {
          error: {
            code: failure.code.slice(0, 100),
            message: failure.message.slice(0, 4000),
          },
        }
      : {}),
    warnings: [],
  };
  try {
    const written = await journal.writeResult(result);
    await journal.append(
      {
        type: "operation.finished",
        status,
        resultDigest: written.sha256,
        cancelled: false,
      },
      ++sequence,
    );
  } catch {
    /* An audit gap: the engine outcome below is still reported. */
  }
  await journal.close();
  if (failure) throw new OperationError(failure, runId);
  return {
    runId,
    path: path!,
    artifactId: plan.artifactId,
    lockCaptured: plan.lockCaptured,
  };
}

export async function replayArtifact(
  reference: string,
  settings: ArtifactOperationSettings & { name?: string; output?: string },
): Promise<Recorded> {
  return recorded("replay", settings, async () => {
    const source = await loadArtifact(reference, settings.cache);
    const parent = await realpath(resolve(settings.output ?? ".")).catch(
      () => undefined,
    );
    const name = settings.name ?? source.artifact.plan.profile.name;
    return {
      artifactId: source.artifact.id,
      lockCaptured: Boolean(source.artifact.lockDigest),
      intent: (runId) => ({
        schemaVersion: 1,
        kind: "operation-intent",
        variant: "replay",
        runId,
        createdAt: new Date().toISOString(),
        artifactId: source.artifact.id,
        destination: join(parent ?? resolve(settings.output ?? "."), name),
      }),
      run: () =>
        publishArtifact(source.artifact, source.files, {
          ...(settings.name ? { name: settings.name } : {}),
          output: settings.output,
        }),
      completed: (target) => ({
        type: "artifact.replayed",
        target,
        artifactId: source.artifact.id,
      }),
    };
  });
}

export async function exportStoredArtifact(
  reference: string,
  destination: string,
  settings: ArtifactOperationSettings,
): Promise<Recorded> {
  return recorded("export", settings, async () => {
    const source = await loadArtifact(reference, settings.cache);
    const target = resolve(destination);
    return {
      artifactId: source.artifact.id,
      lockCaptured: Boolean(source.artifact.lockDigest),
      intent: (runId) => ({
        schemaVersion: 1,
        kind: "operation-intent",
        variant: "export",
        runId,
        createdAt: new Date().toISOString(),
        artifactId: source.artifact.id,
        destination: join(dirname(target), basename(target)),
      }),
      run: () => exportArtifact(reference, destination, settings.cache),
      completed: (path) => ({
        type: "artifact.exported",
        destination: path,
        artifactId: source.artifact.id,
      }),
    };
  });
}
