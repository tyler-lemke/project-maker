import type { Command } from "commander";
import { realpath } from "node:fs/promises";
import { ProjectError } from "../domain/errors.js";
import { executeRetry, reviewRetry } from "../application/retry.js";
import {
  assertRunId,
  inspectRun,
  listRuns,
  type RunInspection,
  type RunSummary,
} from "../application/runs.js";
import { inspectLock, releaseAbandonedLock } from "../operations/lock.js";
import { terminalSafe } from "../operations/sanitize.js";
import { printJson, type Options } from "./setup-commands.js";

const safe = (text: string): string => terminalSafe(text).text;
const statusText = (s: RunSummary["declared"]): string =>
  `source ${s.source} · install ${s.install} · verification ${s.verification}`;

function printSummary(run: RunSummary): void {
  console.log(
    `${run.runId}  ${run.variant.padEnd(8)} ${run.state.padEnd(11)} ${statusText(run.declared)}${run.project ? `\n    ${safe(run.project)}` : ""}${run.problems.length ? `\n    ! ${run.problems.map(safe).join("; ")}` : ""}`,
  );
}
function printInspection(run: RunInspection): void {
  printSummary(run);
  console.log(
    `  Recorded: ${run.cancelled ? "cancelled · " : ""}${run.auditGap ? "audit gap (result without closing event) · " : ""}${run.lastBoundary ? `last boundary ${run.lastBoundary.type} #${run.lastBoundary.sequence}` : "no boundary recorded"}${run.incompleteTail ? ` · unfinished trailing line (${run.incompleteTail} bytes)` : ""}`,
  );
  if (run.error)
    console.log(`  Error ${run.error.code}: ${safe(run.error.message)}`);
  if (run.observed)
    console.log(
      `  On disk now: source ${run.observed.source}, install ${run.observed.install}`,
    );
  if (run.lock.state !== "absent")
    console.log(
      `  Lock: ${run.lock.state}${run.lock.owner ? ` (run ${run.lock.owner.runId}, pid ${run.lock.owner.pid}, ${run.lock.owner.createdAt}; diagnostic only)` : ""}${run.lock.releasable ? " — the owner is gone on this host; release-lock can remove it." : run.lock.releaseBlocked ? ` — ${safe(run.lock.releaseBlocked.message)}` : ""}`,
    );
  if (run.retry.eligible)
    console.log(
      "  Retry: allowed for install and/or verify. Review first with `runs retry --install` or `--verify`.",
    );
  else
    for (const b of run.retry.blockers)
      console.log(
        `  Retry blocked ${b.code}: ${safe(b.message)}${b.remedy ? ` ${safe(b.remedy)}` : ""}`,
      );
}

export function registerRunsCommands(program: Command): void {
  const runs = program
    .command("runs")
    .description("Inspect operation history and conservatively retry install");
  runs
    .command("list", { isDefault: true })
    .description("List recorded operations (read-only)")
    .option("--cache <directory>")
    .option("--json")
    .action(async (options: Options) => {
      const found = await listRuns(options.cache as string | undefined);
      if (options.json) printJson(found);
      else {
        if (!found.runs.length) console.log("No recorded operations.");
        for (const run of found.runs) printSummary(run);
        if (found.truncated) console.log("Only the newest records are listed.");
        if (found.skipped)
          console.log(`${found.skipped} entries are not run records.`);
      }
    });
  runs
    .command("show <runId>")
    .description(
      "Show one operation, what is on disk now and whether it can be retried (read-only)",
    )
    .option("--cache <directory>")
    .option("--json")
    .action(async (runId: string, options: Options) => {
      const run = await inspectRun(
        options.cache as string | undefined,
        assertRunId(runId),
      );
      if (options.json) printJson(run);
      else printInspection(run);
    });
  runs
    .command("retry <runId>")
    .description(
      "Re-run only dependency installation and/or checks for a completed, unchanged source",
    )
    .option("--project <path>", "Must name the project this run created")
    .option("--install", "Install application dependencies")
    .option("--verify", "Install, then run checks (implies --install)")
    .option("--cache <directory>")
    .option("--npm-cache <directory>")
    .option("--offline")
    .option("--json")
    .action(async (runId: string, options: Options) => {
      if (!options.install && !options.verify)
        throw new ProjectError(
          "RETRY_ACTION_REQUIRED",
          "Choose what to retry: --install and/or --verify. Nothing else is ever re-run.",
          2,
        );
      const review = await reviewRetry(assertRunId(runId), {
        cache: options.cache as string | undefined,
        ...(options.npmCache ? { npmCache: String(options.npmCache) } : {}),
        offline: Boolean(options.offline),
        verify: Boolean(options.verify),
        ...(options.project ? { project: String(options.project) } : {}),
      });
      if (!options.json)
        console.log(
          `Retrying ${review.freeze.project}\n${review.disclosures.map((d) => `  ${d}`).join("\n")}`,
        );
      const result = await executeRetry(review, { processSignals: true });
      if (options.json)
        printJson({
          retried: result.originalRunId,
          runId: result.runId,
          project: result.project,
          status: result.status,
          installedArtifact: result.installedArtifactId,
          ...(result.evidencePath ? { evidencePath: result.evidencePath } : {}),
        });
      else
        console.log(
          `Run ${result.runId}: ${statusText(result.status)}${result.evidencePath ? `\nEvidence: ${result.evidencePath}` : ""}`,
        );
    });
  runs
    .command("release-lock <runId>")
    .description(
      "Remove one abandoned project lock when its same-host owner is provably gone",
    )
    .requiredOption("--project <path>")
    .option("--yes", "Confirm the release")
    .option("--cache <directory>")
    .option("--json")
    .action(async (runId: string, options: Options) => {
      if (!options.yes)
        throw new ProjectError(
          "CONFIRMATION_REQUIRED",
          "Pass --yes to release the lock. It is removed only with proof that its owner is gone.",
          2,
        );
      const run = await inspectRun(
        options.cache as string | undefined,
        assertRunId(runId),
      );
      const named = await realpath(String(options.project)).catch(
        () => undefined,
      );
      const known = run.project
        ? await realpath(run.project).catch(() => undefined)
        : undefined;
      if (!named || !known || named !== known)
        throw new ProjectError(
          "PROJECT_MISMATCH",
          "--project does not name the project this run recorded.",
          2,
        );
      const seen = await inspectLock(known);
      if (seen.state !== "present")
        throw new ProjectError(
          "NO_LOCK",
          seen.state === "absent"
            ? "There is no lock to release."
            : `The lock is unsafe and was not touched: ${seen.reason}`,
          1,
        );
      const result = await releaseAbandonedLock(known, seen.identity);
      if (!result.released)
        throw new ProjectError(
          result.code ?? "LOCK_NOT_RELEASED",
          `${result.reason ?? "The lock was not released."} The lock was left in place.`,
          1,
        );
      if (options.json) printJson({ released: true, project: known });
      else console.log(`Released the abandoned lock in ${known}.`);
    });
}
