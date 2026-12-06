import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  type FileHandle,
} from "node:fs/promises";
import { join } from "node:path";
import { ProjectError } from "../domain/errors.js";
import { cacheDirectory, ensureCache } from "../setup/cache.js";
import {
  runIdSchema,
  operationEventSchema,
  operationIntentSchema,
  operationResultSchema,
  structuralTypes,
  type EventBody,
  type OperationEvent,
  type OperationIntent,
  type OperationResult,
} from "./contracts.js";
import { LIMITS } from "./limits.js";

const EVENTS_FILE_LIMIT = 32 * 1024 * 1024;
const sha = (data: Buffer | string): string =>
  createHash("sha256").update(data).digest("hex");

async function exclusiveFile(
  path: string,
  data: string,
): Promise<{ sha256: string }> {
  // Exclusive, private, flushed: an existing record is never overwritten.
  const handle = await open(path, "wx", 0o600);
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
  return { sha256: sha(data) };
}

export interface JournalCreate {
  cache?: string;
  runId: string;
  intent: OperationIntent;
  /** Record budget and structural reserve; defaults are the documented limits. */
  budget?: { records: number; reserved: number };
}
/**
 * One operation's durable history under cache/runs/<runId>/. Required
 * boundaries are appended through an owned handle and flushed before the
 * caller proceeds. A journal is inspectable history, not a transaction.
 */
export class RunJournal {
  private sequence = 0;
  private structuralCount = 0;
  private count = 0;
  private logBytes = 0;
  private logTruncated = false;
  private chain: Promise<unknown> = Promise.resolve();
  private failure: unknown;
  private closed = false;
  private constructor(
    readonly runId: string,
    readonly directory: string,
    private readonly events: FileHandle,
    private readonly log: FileHandle,
    private readonly planId?: string,
    private readonly budget: { records: number; reserved: number } = {
      records: LIMITS.eventRecords,
      reserved: LIMITS.reservedStructuralRecords,
    },
  ) {}

  static async create(input: JournalCreate): Promise<RunJournal> {
    const intent = operationIntentSchema.parse(input.intent);
    if (intent.runId !== input.runId)
      throw new ProjectError("JOURNAL_FAILED", "Intent run identity differs.");
    const root = await ensureCache(input.cache);
    const runs = join(root, "runs");
    try {
      await mkdir(runs, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const runsStat = await lstat(runs);
    if (!runsStat.isDirectory() || runsStat.isSymbolicLink())
      throw new ProjectError(
        "UNSAFE_CACHE",
        "cache/runs must be a real directory.",
      );
    const directory = join(runs, input.runId);
    await mkdir(directory, { mode: 0o700 });
    const text = JSON.stringify(intent, null, 2) + "\n";
    if (Buffer.byteLength(text) > LIMITS.recordJsonBytes)
      throw new ProjectError(
        "JOURNAL_FAILED",
        "Operation intent is too large.",
      );
    await exclusiveFile(join(directory, "intent.json"), text);
    const events = await open(join(directory, "events.ndjson"), "wx", 0o600);
    const log = await open(join(directory, "operation.log"), "wx", 0o600);
    return new RunJournal(
      input.runId,
      directory,
      events,
      log,
      "planId" in intent ? intent.planId : undefined,
      input.budget,
    );
  }

  get truncated(): boolean {
    return this.logTruncated;
  }
  /** True once a required write failed; later required writes are refused. */
  get failed(): unknown {
    return this.failure;
  }

  /**
   * Append one semantic event and flush it. Non-structural events are dropped
   * (returning undefined) when only the structural reserve remains; a
   * structural event beyond the hard cap fails.
   */
  append(
    body: EventBody,
    /** Coordinator-assigned; delivered-but-unpersisted output events share the counter. */
    sequence?: number,
  ): Promise<OperationEvent | undefined> {
    const run = this.chain.then(async () => {
      if (this.failure) throw this.failure;
      if (this.closed)
        throw new ProjectError("JOURNAL_FAILED", "Journal is closed.");
      const structural = structuralTypes.has(body.type);
      if (
        this.count >=
        this.budget.records - (structural ? 0 : this.budget.reserved)
      ) {
        if (structural)
          throw new ProjectError(
            "JOURNAL_FAILED",
            "Operation event budget exhausted.",
          );
        return undefined;
      }
      const event = operationEventSchema.parse({
        schemaVersion: 1,
        runId: this.runId,
        sequence: sequence ?? this.sequence + 1,
        observedAt: new Date().toISOString(),
        ...(this.planId ? { planId: this.planId } : {}),
        ...body,
      });
      const line = JSON.stringify(event) + "\n";
      if (Buffer.byteLength(line) > LIMITS.eventRecordBytes)
        throw new ProjectError("JOURNAL_FAILED", "Event record is too large.");
      if (event.sequence <= this.sequence)
        throw new ProjectError(
          "JOURNAL_FAILED",
          "Event sequence must increase.",
        );
      await this.events.appendFile(line);
      await this.events.sync();
      this.sequence = event.sequence;
      this.count++;
      if (structural) this.structuralCount++;
      return event;
    });
    this.chain = run.catch((error) => {
      // A failed required write blocks everything after it.
      if (!this.failure) this.failure = error;
    });
    return run;
  }

  /** Output goes to a bounded log, never into the semantic event journal. */
  async writeLog(
    phase: string,
    stream: string,
    line: string,
  ): Promise<{ written: boolean; truncatedNow: boolean }> {
    if (this.closed || this.logTruncated)
      return { written: false, truncatedNow: false };
    const record = `${new Date().toISOString()} ${phase} ${stream} ${line}\n`;
    const bytes = Buffer.byteLength(record);
    if (this.logBytes + bytes > LIMITS.operationLogBytes) {
      this.logTruncated = true;
      await this.log
        .appendFile(
          `[output truncated: ${LIMITS.operationLogBytes} byte limit]\n`,
        )
        .catch(() => undefined);
      return { written: false, truncatedNow: true };
    }
    await this.log.appendFile(record);
    this.logBytes += bytes;
    return { written: true, truncatedNow: false };
  }

  async writeResult(result: OperationResult): Promise<{ sha256: string }> {
    const parsed = operationResultSchema.parse(result);
    const text = JSON.stringify(parsed, null, 2) + "\n";
    if (Buffer.byteLength(text) > LIMITS.recordJsonBytes)
      throw new ProjectError(
        "JOURNAL_FAILED",
        "Operation result is too large.",
      );
    return exclusiveFile(join(this.directory, "result.json"), text);
  }

  /** Each attempt owns its evidence; nothing is derived from the artifact identity. */
  async writeEvidence(
    evidence: unknown,
  ): Promise<{ path: string; sha256: string }> {
    const path = join(this.directory, "evidence.json");
    const { sha256 } = await exclusiveFile(
      path,
      JSON.stringify(evidence, null, 2) + "\n",
    );
    return { path, sha256 };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.chain.catch(() => undefined);
    await this.log.sync().catch(() => undefined);
    await this.events.close().catch(() => undefined);
    await this.log.close().catch(() => undefined);
  }
}

export interface RunRecord {
  runId: string;
  /** False for an unknown newer schema; such a run is inspectable but never retryable. */
  supported: boolean;
  intent?: OperationIntent;
  events: OperationEvent[];
  /** Bytes of a final line without a newline, if any. Earlier lines remain valid. */
  incompleteTail?: number;
  /** The last validated structural boundary; a start without a finish is not success. */
  lastBoundary?: OperationEvent;
  result?: OperationResult;
  /** A result exists but the closing operation.finished event was never recorded. */
  auditGap: boolean;
  problems: string[];
}

async function boundedJson(
  path: string,
  limit: number,
): Promise<string | undefined> {
  const stat = await lstat(path).catch(() => undefined);
  if (!stat) return undefined;
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > limit)
    throw new ProjectError("UNSAFE_CACHE", `Invalid run record: ${path}`);
  return readFile(path, "utf8");
}

/** Read and validate one run without trusting it: bounded, strict and sequential. */
export async function readRun(
  cache: string | undefined,
  runId: string,
): Promise<RunRecord> {
  // Read-only: a missing cache or run is "not found", never created.
  const root = cacheDirectory(cache);
  const rootStat = await lstat(root).catch(() => undefined);
  if (rootStat && (!rootStat.isDirectory() || rootStat.isSymbolicLink()))
    throw new ProjectError("UNSAFE_CACHE", "Cache must be a real directory.");
  const directory = join(root, "runs", runId);
  const record: RunRecord = {
    runId,
    supported: true,
    events: [],
    auditGap: false,
    problems: [],
  };
  const stat = await lstat(directory).catch(() => undefined);
  if (!stat || !stat.isDirectory() || stat.isSymbolicLink())
    throw new ProjectError("RUN_NOT_FOUND", `No operation record ${runId}.`);
  try {
    const raw = await boundedJson(
      join(directory, "intent.json"),
      LIMITS.recordJsonBytes,
    );
    if (raw === undefined) record.problems.push("intent.json is missing");
    else {
      const json = JSON.parse(raw) as { schemaVersion?: unknown };
      if (json.schemaVersion !== 1) record.supported = false;
      else {
        const parsed = operationIntentSchema.safeParse(json);
        if (!parsed.success || parsed.data.runId !== runId)
          record.problems.push("intent.json is invalid");
        else record.intent = parsed.data;
      }
    }
  } catch (error) {
    record.problems.push(`intent.json unreadable: ${(error as Error).message}`);
  }
  try {
    const raw = await boundedJson(
      join(directory, "events.ndjson"),
      EVENTS_FILE_LIMIT,
    );
    if (raw) {
      const segments = raw.split("\n");
      const tail = segments.pop() ?? "";
      if (tail) record.incompleteTail = Buffer.byteLength(tail);
      let previous = 0;
      for (const [index, line] of segments.entries()) {
        let valid: OperationEvent | undefined;
        if (Buffer.byteLength(line) <= LIMITS.eventRecordBytes)
          try {
            const parsed = operationEventSchema.safeParse(JSON.parse(line));
            if (
              parsed.success &&
              parsed.data.runId === runId &&
              parsed.data.sequence > previous
            )
              valid = parsed.data;
          } catch {
            /* Reported below. */
          }
        if (!valid) {
          record.problems.push(`event line ${index + 1} is invalid`);
          break;
        }
        previous = valid.sequence;
        record.events.push(valid);
        if (structuralTypes.has(valid.type)) record.lastBoundary = valid;
      }
    }
  } catch (error) {
    record.problems.push(`events unreadable: ${(error as Error).message}`);
  }
  try {
    const raw = await boundedJson(
      join(directory, "result.json"),
      LIMITS.recordJsonBytes,
    );
    if (raw !== undefined) {
      const parsed = operationResultSchema.safeParse(JSON.parse(raw));
      if (parsed.success && parsed.data.runId === runId)
        record.result = parsed.data;
      else record.problems.push("result.json is invalid");
    }
  } catch (error) {
    record.problems.push(`result unreadable: ${(error as Error).message}`);
  }
  record.auditGap =
    record.result !== undefined &&
    !record.events.some((e) => e.type === "operation.finished");
  return record;
}

/**
 * Names of run directories, newest first by directory time. Only validated
 * run ids are returned, so a stray name is never read as a path. Read-only.
 */
export async function listRunIds(
  cache: string | undefined,
  limit = 500,
): Promise<{ ids: string[]; skipped: number; truncated: boolean }> {
  const root = cacheDirectory(cache);
  const rootStat = await lstat(root).catch(() => undefined);
  if (!rootStat) return { ids: [], skipped: 0, truncated: false };
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink())
    throw new ProjectError("UNSAFE_CACHE", "Cache must be a real directory.");
  const runs = join(root, "runs");
  const runsStat = await lstat(runs).catch(() => undefined);
  if (!runsStat) return { ids: [], skipped: 0, truncated: false };
  if (!runsStat.isDirectory() || runsStat.isSymbolicLink())
    throw new ProjectError(
      "UNSAFE_CACHE",
      "cache/runs must be a real directory.",
    );
  const names = await readdir(runs);
  const valid = names.filter((name) => runIdSchema.safeParse(name).success);
  const dated: { id: string; at: number }[] = [];
  for (const id of valid) {
    const stat = await lstat(join(runs, id)).catch(() => undefined);
    if (stat?.isDirectory() && !stat.isSymbolicLink())
      dated.push({ id, at: stat.mtimeMs });
  }
  dated.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
  return {
    ids: dated.slice(0, limit).map((d) => d.id),
    skipped: names.length - dated.length,
    truncated: dated.length > limit,
  };
}
