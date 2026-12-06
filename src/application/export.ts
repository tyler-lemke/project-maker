import { open } from "node:fs/promises";
import { resolve } from "node:path";
import { ProjectError } from "../domain/errors.js";
import { terminalSafe } from "../operations/sanitize.js";
import { sanitizeLog } from "../setup/runner.js";

export const SUMMARY_LIMITS = {
  logLines: 2000,
  lineChars: 2000,
  totalBytes: 1024 * 1024,
} as const;

export interface OperationSummary {
  schemaVersion: 1;
  kind: "operation-summary";
  runId?: string;
  status: { source: string; install: string; verification: string };
  cancelled: boolean;
  project?: string;
  sourceArtifactId?: string;
  installedArtifactId?: string;
  evidencePath?: string;
  error?: { code: string; message: string };
  retained: { role: string; path: string }[];
  warnings: string[];
  phases: {
    id: string;
    label: string;
    status: string;
    durationMs?: number;
    exitCode?: number | null;
  }[];
  unavailable: { stage: string; detail: string }[];
  log: { lines: string[]; discarded: number };
}

const safe = (text: string): string =>
  sanitizeLog(terminalSafe(text).text).slice(0, SUMMARY_LIMITS.lineChars);
const cleanDeep = <T>(value: T): T => {
  if (typeof value === "string") return safe(value) as T;
  if (Array.isArray(value)) return value.map(cleanDeep) as T;
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, cleanDeep(v)]),
    ) as T;
  return value;
};

/** Bound and sanitize a summary before it is written anywhere. */
export function boundSummary(summary: OperationSummary): OperationSummary {
  const cleaned = cleanDeep(summary);
  const lines = cleaned.log.lines.slice(-SUMMARY_LIMITS.logLines);
  return {
    ...cleaned,
    log: {
      lines,
      discarded:
        cleaned.log.discarded + (cleaned.log.lines.length - lines.length),
    },
  };
}

/**
 * Write a summary to an explicitly chosen new file. Exclusive: an existing
 * file is never overwritten. Only bounded, sanitized data is written.
 */
export async function writeSummary(
  path: string,
  summary: OperationSummary,
): Promise<string> {
  if (!path || path.length > 4096 || path.includes("\0"))
    throw new ProjectError(
      "INVALID_PATH",
      "Enter a file path (at most 4096 characters).",
    );
  const target = resolve(path);
  const body = `${JSON.stringify(boundSummary(summary), null, 2)}\n`;
  if (Buffer.byteLength(body) > SUMMARY_LIMITS.totalBytes)
    throw new ProjectError(
      "SUMMARY_TOO_LARGE",
      "The summary exceeds its size limit.",
    );
  try {
    const handle = await open(target, "wx", 0o600);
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
