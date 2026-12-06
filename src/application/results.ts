import { lstat, open } from "node:fs/promises";
import { join } from "node:path";
import { messageOf, ProjectError } from "../domain/errors.js";
import {
  phaseLabels,
  type OperationResult,
  type PhaseId,
  type StepStatus,
} from "../operations/contracts.js";
import { readRun } from "../operations/journal.js";
import { terminalSafe } from "../operations/sanitize.js";
import type { SetupPlan } from "../setup/contracts.js";
import { sanitizeLog } from "../setup/runner.js";
import type { GenerateResult } from "./execute.js";
import type { ExecutionReview } from "./review.js";

export interface PlannedPhase {
  id: PhaseId;
  label: string;
}
/**
 * Phases a run is expected to go through, in order, for the reviewed plan.
 * This is a forecast for display only: a phase is shown as observed when its
 * events arrive, and one that never starts is shown as not run.
 */
export function plannedPhases(
  plan: Pick<SetupPlan, "adapter" | "profile" | "features">,
  review: Pick<ExecutionReview, "install" | "verify">,
): PlannedPhase[] {
  const ids: PhaseId[] = [];
  if (plan.adapter !== "builtin") {
    ids.push("creator-install");
    if (plan.adapter === "expo") ids.push("template-download");
    ids.push("creator");
  }
  ids.push("publication");
  if (review.install) ids.push("install");
  if (review.verify) {
    if (plan.adapter === "expo") ids.push("expo-compatibility");
    ids.push("compatibility", "checks", "build");
    const auth = plan.features?.includes("auth");
    if (plan.profile.app === "cli") ids.push("cli-runtime");
    else if (
      ["web", "api"].includes(plan.profile.app) ||
      plan.features?.includes("backend")
    )
      if (plan.adapter !== "next" && !auth) ids.push("http");
    ids.push("package");
  }
  return ids.map((id) => ({ id, label: phaseLabels[id] }));
}

export const shellQuote = (path: string): string =>
  `'${path.replaceAll("'", "'\\''")}'`;

/**
 * Commands to run next, taken from the generated project's own package.json
 * (bounded, regular file only). Nothing is started automatically.
 */
export async function followUpCommands(
  project: string,
  installed: boolean,
): Promise<string[]> {
  const commands = [`cd ${shellQuote(project)}`];
  if (!installed) commands.push("npm install");
  const path = join(project, "package.json");
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 256 * 1024)
      return commands;
    const handle = await open(path, "r");
    let scripts: Record<string, unknown> = {};
    try {
      scripts =
        (
          JSON.parse((await handle.readFile()).toString("utf8")) as {
            scripts?: Record<string, unknown>;
          }
        ).scripts ?? {};
    } finally {
      await handle.close();
    }
    if (typeof scripts.dev === "string") commands.push("npm run dev");
    else if (typeof scripts.start === "string") commands.push("npm start");
  } catch {
    /* A missing or unreadable package.json simply yields no run command. */
  }
  return commands;
}

export interface ExecutionResultData {
  status: StepStatus;
  cancelled: boolean;
  project?: string;
  runId?: string;
  sourceArtifactId?: string;
  installedArtifactId?: string;
  evidencePath?: string;
  error?: { code: string; message: string; exitCode: number };
  retained: { role: string; path: string }[];
  warnings: string[];
  commands: string[];
  auditGap?: boolean;
}
const clean = (text: string): string =>
  sanitizeLog(terminalSafe(text).text).slice(0, 4000);

/** The settled result of a run that completed. */
export async function summarizeSuccess(
  result: GenerateResult,
): Promise<ExecutionResultData> {
  const recorded: OperationResult = result.result;
  return {
    status: recorded.status,
    cancelled: false,
    project: result.created,
    runId: result.runId,
    ...(recorded.sourceArtifactId
      ? { sourceArtifactId: recorded.sourceArtifactId }
      : {}),
    ...(recorded.installedArtifactId
      ? { installedArtifactId: recorded.installedArtifactId }
      : {}),
    ...(result.evidencePath ? { evidencePath: result.evidencePath } : {}),
    retained: recorded.retained.map((r) => ({ role: r.role, path: r.path })),
    warnings: recorded.warnings.map(clean),
    commands: await followUpCommands(result.created, result.installed),
    ...(result.auditGap ? { auditGap: true } : {}),
  };
}

/**
 * The settled result of a run that failed or was cancelled. The journal's
 * terminal record is read (bounded) when there is one, so the source,
 * install and verification statuses and retained paths are what the engine
 * observed, not a guess from the error text.
 */
export async function summarizeFailure(
  error: unknown,
  cache?: string,
): Promise<ExecutionResultData> {
  const failure =
    error instanceof ProjectError
      ? error
      : new ProjectError("OPERATION_FAILED", messageOf(error), 1);
  const runId = (error as { runId?: string }).runId;
  const base: ExecutionResultData = {
    status: {
      source: "not-started",
      install: "not-started",
      verification: "not-started",
    },
    cancelled: failure.code === "CANCELLED",
    ...(runId ? { runId } : {}),
    error: {
      code: failure.code,
      message: clean(failure.message),
      exitCode: failure.exitCode,
    },
    retained: [],
    warnings: [],
    commands: [],
  };
  if (!runId) return base;
  try {
    const record = await readRun(cache, runId);
    const r = record.result;
    if (!r) return { ...base, auditGap: true };
    const installed = r.status.install === "completed";
    return {
      ...base,
      status: r.status,
      cancelled: r.cancelled || base.cancelled,
      ...(r.project ? { project: r.project } : {}),
      ...(r.sourceArtifactId ? { sourceArtifactId: r.sourceArtifactId } : {}),
      ...(r.installedArtifactId
        ? { installedArtifactId: r.installedArtifactId }
        : {}),
      ...(r.evidence ? { evidencePath: r.evidence.path } : {}),
      retained: r.retained.map((x) => ({ role: x.role, path: x.path })),
      warnings: r.warnings.map(clean),
      // After a failure the source (if published) is still there to continue from.
      commands:
        r.project && r.status.source === "published"
          ? await followUpCommands(r.project, installed)
          : [],
      ...(record.auditGap ? { auditGap: true } : {}),
    };
  } catch {
    return base;
  }
}
