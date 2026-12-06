import { ProjectError } from "../domain/errors.js";
import {
  phaseIds,
  phaseLabels,
  type EventBody,
  type OperationEvent,
  type OperationResult,
  type PhaseId,
} from "../operations/contracts.js";
import type { RunJournal } from "../operations/journal.js";
import { LineSanitizer } from "../operations/sanitize.js";
import type { RunnerEvent, RunnerOptions } from "../setup/runner.js";

export interface PhaseRecorderIo {
  runId: string;
  planId: () => string | undefined;
  secrets: readonly string[];
  journal: () => RunJournal;
  /** Deliver an event to the isolated presentation observer. */
  deliver: (event: OperationEvent) => void;
  sequence: () => number;
  /** Persist a required boundary (and deliver it). */
  append: (body: EventBody) => Promise<OperationEvent | undefined>;
  /** Owned paths allocated during the run, shared with the caller's result. */
  retained: OperationResult["retained"];
}

/**
 * The shared recording of child phases for one operation: awaited lifecycle
 * gates that append required boundaries, and complete sanitized output lines
 * delivered to observers and persisted to the bounded log off the pipe path.
 */
export class PhaseRecorder {
  droppedLines = 0;
  longLines = 0;
  private pendingLogBytes = 0;
  private logChain: Promise<unknown> = Promise.resolve();
  private readonly sanitizers = new Map<string, LineSanitizer>();
  constructor(private readonly io: PhaseRecorderIo) {}

  private sanitizer(phase: string, stream: "stdout" | "stderr") {
    const key = `${phase}:${stream}`;
    let existing = this.sanitizers.get(key);
    if (!existing) {
      existing = new LineSanitizer({
        secrets: this.io.secrets,
        emit: (text) => {
          const planId = this.io.planId();
          const event: OperationEvent = {
            schemaVersion: 1,
            runId: this.io.runId,
            sequence: this.io.sequence(),
            observedAt: new Date().toISOString(),
            ...(planId ? { planId } : {}),
            type: "phase.output",
            phaseId: phase as PhaseId,
            stream,
            text,
          };
          this.io.deliver(event);
          // Persist off the pipe path with a bounded backlog.
          const size = Buffer.byteLength(text) + 64;
          if (this.pendingLogBytes + size > 1024 * 1024) {
            this.droppedLines++;
            return;
          }
          this.pendingLogBytes += size;
          this.logChain = this.logChain
            .then(() => this.io.journal().writeLog(phase, stream, text))
            .catch(() => undefined)
            .finally(() => {
              this.pendingLogBytes -= size;
            });
        },
        onDropped: () => {
          this.longLines++;
        },
      });
      this.sanitizers.set(key, existing);
    }
    return existing;
  }
  private async flushPhase(phase: string): Promise<void> {
    for (const stream of ["stdout", "stderr"] as const) {
      const key = `${phase}:${stream}`;
      this.sanitizers.get(key)?.end();
      this.sanitizers.delete(key);
    }
    await this.logChain;
  }
  private known(phase: string): PhaseId {
    if (!(phaseIds as readonly string[]).includes(phase))
      throw new ProjectError(
        "UNKNOWN_PHASE",
        `Unrecognized phase ${phase}.`,
        1,
      );
    return phase as PhaseId;
  }

  readonly gates: NonNullable<RunnerOptions["gates"]> = {
    beforePhase: async (phase) => {
      const phaseId = this.known(phase);
      await this.io.append({
        type: "phase.started",
        phaseId,
        label: phaseLabels[phaseId],
      });
    },
    afterPhase: async (result) => {
      try {
        await this.flushPhase(result.phase);
        await this.io.append({
          type: "phase.finished",
          phaseId: this.known(result.phase),
          outcome: result.status,
          exitCode: result.exitCode,
          durationMs: result.durationMs,
          ...(result.shutdown ? { shutdown: result.shutdown } : {}),
        });
      } catch {
        // failJournal already requested cancellation; the child outcome stands.
      }
    },
    resource: async (role, path) => {
      await this.io.append({ type: "resource.allocated", role, path });
      this.io.retained.push({ role, path });
    },
  };
  /** The runner's raw output observer. */
  readonly onRunnerEvent = (event: RunnerEvent): void => {
    if (event.type === "phase.output")
      this.sanitizer(event.phase, event.stream).write(event.chunk);
  };
  /** After the last phase: end every open line and wait for the log to drain. */
  async settle(): Promise<void> {
    await this.logChain;
    for (const s of this.sanitizers.values()) s.end();
    await this.logChain;
  }
}
