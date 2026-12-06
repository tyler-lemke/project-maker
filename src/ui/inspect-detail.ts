import type { DoctorCheck } from "../setup/doctor.js";
import { FILE_ROWS, safe, type InspectState } from "./inspect.js";
import { focusedControl, type UiState } from "./state.js";

const size = (bytes: number): string =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(1)} KiB`
      : `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
const MARK: Record<DoctorCheck["status"], string> = {
  ready: "✓",
  missing: "✗",
  incompatible: "✗",
  unavailable: "–",
};
/** A failure as a short code line plus its reason, so the reason is not cut off. */
const failure = (code: string, message: string): string[] => [
  `✗ ${safe(code, 40)}`,
  safe(message, 240),
];
const checkLine = (c: DoctorCheck): string =>
  `${MARK[c.status]} ${safe(c.name, 60)} (${c.required ? "required" : "optional"}) ${c.status}: ${safe(c.detail, 120)}${c.status === "ready" ? "" : ` Fix: ${safe(c.repair, 160)}`}`;

/**
 * Text for the Inspect screen's detail pane. Everything that came from a file,
 * path, probe or error is cleaned at this display boundary; identities stay as
 * the raw hashes.
 */
export function inspectLines(state: UiState): {
  about: string[];
  status: string[];
} {
  const i: InspectState = state.inspect;
  const id = focusedControl(state)?.id ?? "";
  const about: string[] = [];
  const status: string[] = [];
  const cache = state.draft.execution.cache;
  const cacheText = cache ? safe(cache, 120) : "the default cache folder";

  if (i.mode === "upgrade" || i.mode === "upgrading" || i.mode === "upgraded")
    return upgradeLines(state, id);
  if (i.mode === "reviewing") {
    about.push("Checking the destination. Nothing is written yet.");
    return { about, status: ["Esc cancels the review."] };
  }
  if (i.mode === "confirm" && i.review) {
    const r = i.review;
    about.push(
      `Destination (new, never overwritten): ${safe(r.destination, 300)}`,
      `${r.kind === "export" ? "Export" : "Replay"} artifact ${r.artifactId.slice(0, 12)}: ${r.fileCount} files (${size(r.bytes)}), ${r.executableCount} executable.`,
      r.kind === "replay"
        ? `Captured package name stays "${safe(r.capturedName, 64)}" whatever the folder is called.`
        : "Writes the artifact record and its content-addressed blobs.",
      r.lockCaptured
        ? "A captured dependency lock is included."
        : "No dependency lock was captured; installing resolves transitive dependencies.",
      "Bytes and executable modes are copied from the cache and checked by digest. Nothing is installed or run. The operation is recorded in the cache's run journal.",
    );
    if (r.collision) {
      status.push(...failure(r.collision.code, r.collision.message));
      status.push("Back, then choose a path that does not exist yet.");
    } else status.push("Focus starts on Back; Create writes exactly this.");
    return { about, status };
  }
  if (i.mode === "running")
    return {
      about: ["Writing the new destination."],
      status: ["Not interruptible; it finishes on its own."],
    };
  if (i.mode === "result" && i.outcome) {
    if (i.outcome.ok) {
      const r = i.outcome.result;
      about.push(
        `${r.kind === "export" ? "Exported" : "Replayed"}: ${safe(r.path, 300)}`,
        `Artifact: ${r.artifactId}`,
        `Run: ${r.runId}`,
        r.lockCaptured
          ? "Captured dependency lock included."
          : "No dependency lock was captured.",
        "Source only: nothing was installed or verified.",
      );
      status.push("✓ Created. Source was published; install is not requested.");
    } else {
      about.push("Nothing was published at the destination by this request.");
      status.push(...failure(i.outcome.code, i.outcome.message));
    }
    return { about, status };
  }

  if (i.outcome && !i.outcome.ok)
    status.push(...failure(i.outcome.code, i.outcome.message));

  if (id === "inspect.diagnose") {
    const d = i.doctor;
    if (d.state === "idle") {
      const plan = state.operation.kind === "resolved-review";
      about.push(
        "Runs fixed, read-only version checks once, with short time and output limits. Nothing is installed, started, logged into or read from credentials.",
        plan
          ? "A resolved review exists, so creator and, where relevant, Docker or native tools are included."
          : "No resolved review, so only base checks run (Node, npm, output folder). Resolve a review first to include the plan's tools.",
        "Optional tools that are missing never make generation impossible. Native execution is not performed either way.",
      );
    } else if (d.state === "loading")
      about.push("Running read-only probes… Esc cancels and stops them.");
    else if (d.state === "error") status.push(...failure(d.code, d.message));
    else {
      const r = d.value;
      about.push(
        r.scope.planId
          ? `For plan ${r.scope.planId.slice(0, 12)} and output ${safe(r.scope.output, 160)}.`
          : `No frozen plan; output ${safe(r.scope.output, 160)}.`,
        ...r.checks.map(checkLine),
        "Native execution: not performed. Tool presence is not a build or device test.",
      );
      const blocking = r.checks
        .filter((c) => c.required && c.status !== "ready")
        .map((c) => c.name);
      status.push(
        blocking.length
          ? `✗ Required prerequisites not ready: ${blocking.join(", ")}.`
          : "✓ Required prerequisites ready.",
      );
      const optional = r.checks.filter(
        (c) => !c.required && c.status !== "ready",
      );
      if (optional.length)
        status.push(
          `Optional tools not ready: ${optional.map((c) => c.name).join(", ")}. Generation is unaffected.`,
        );
    }
  } else if (id === "inspect.inventory") {
    const v = i.inventory;
    if (v.state === "idle")
      about.push(
        `Lists captured source artifacts in ${cacheText} without changing it. Nothing is pruned.`,
        "Dependency-cache completeness is not assessed: an artifact here does not promise an offline npm install.",
      );
    else if (v.state === "loading") about.push("Reading the cache…");
    else if (v.state === "error") status.push(...failure(v.code, v.message));
    else {
      const r = v.value;
      about.push(
        `${safe(r.root, 200)}`,
        `${r.artifacts.length} artifacts · ${size(r.blobBytes)} of blobs.`,
        "Dependency cache completeness: not assessed.",
      );
      if (r.corrupt.length)
        status.push(
          `✗ ${r.corrupt.length} unreadable or unsafe records: ${r.corrupt
            .slice(0, 3)
            .map((n) => safe(n, 60))
            .join(
              ", ",
            )}${r.corrupt.length > 3 ? "…" : ""}. Nothing was changed; restore them before pruning.`,
        );
    }
  } else if (id === "inspect.history") {
    const h = i.history;
    if (h.state === "idle")
      about.push(
        `Lists recorded operations in ${cacheText}, newest first. Records are read, never changed; nothing is retried or released from here.`,
      );
    else if (h.state === "loading") about.push("Reading the run records…");
    else if (h.state === "error") status.push(...failure(h.code, h.message));
    else
      about.push(
        `${h.value.runs.length} operations${h.value.truncated ? " (newest shown)" : ""}.`,
        ...(h.value.skipped
          ? [`${h.value.skipped} entries are not run records.`]
          : []),
      );
  } else if (id.startsWith("run.")) {
    const runId = id.slice(4);
    const row =
      i.history.state === "ready"
        ? i.history.value.runs.find((r) => r.runId === runId)
        : undefined;
    const r =
      i.selectedRun === runId && i.run.state === "ready"
        ? i.run.value
        : undefined;
    if (i.selectedRun === runId && i.run.state === "loading")
      about.push("Reading the record and comparing the project…");
    else if (i.selectedRun === runId && i.run.state === "error")
      status.push(...failure(i.run.code, i.run.message));
    else if (r) {
      about.push(
        `${r.variant} ${r.state} · ${safe(r.createdAt ?? "unknown time", 40)}`,
        `Recorded: source ${r.declared.source}, install ${r.declared.install}, verification ${r.declared.verification}${r.cancelled ? ", cancelled" : ""}`,
        ...(r.observed
          ? [
              `On disk now: source ${r.observed.source}, install ${r.observed.install}`,
            ]
          : []),
        ...(r.error
          ? [`Error ${safe(r.error.code, 60)}: ${safe(r.error.message, 160)}`]
          : []),
        ...(r.project ? [`Project: ${safe(r.project, 200)}`] : []),
        ...(r.lastBoundary
          ? [
              `Last boundary: ${r.lastBoundary.type} #${r.lastBoundary.sequence}`,
            ]
          : []),
        ...(r.incompleteTail
          ? ["The record ends with an unfinished line."]
          : []),
        ...(r.auditGap ? ["A result exists without its closing event."] : []),
        ...(r.lock.state !== "absent"
          ? [
              `Lock: ${r.lock.state}${r.lock.owner ? `, owner pid ${r.lock.owner.pid} (diagnostic only)` : ""}. ${r.lock.releasable ? "Its owner is gone on this host." : safe(r.lock.releaseBlocked?.message ?? "", 160)}`,
            ]
          : []),
      );
      if (r.retry.eligible) {
        about.push(
          `A retry would only install${r.retry.freeze?.disposition === "captured-lock" ? " from the captured lock (npm ci)" : " (npm install; no lock was captured)"} and optionally verify. From a terminal: project-maker runs retry ${r.runId} --install`,
        );
        status.push(
          "✓ Retry is allowed for install and verify (from the terminal).",
        );
      } else {
        for (const b of r.retry.blockers.slice(0, 4))
          about.push(
            `Blocked ${b.code}: ${safe(b.message, 160)}${b.remedy ? ` ${safe(b.remedy, 160)}` : ""}`,
          );
        status.push(
          `✗ Not retryable: ${r.retry.blockers[0]?.code ?? "unknown"}.`,
        );
      }
      if (r.lock.releasable && r.project)
        about.push(
          `Release the abandoned lock from a terminal: project-maker runs release-lock ${r.runId} --project '${safe(r.project, 200).replaceAll("'", "'\\''")}' --yes`,
        );
    } else if (row)
      about.push(
        `${row.variant} ${row.state}`,
        `Recorded: source ${row.declared.source}, install ${row.declared.install}, verification ${row.declared.verification}`,
        ...(row.project ? [`Project: ${safe(row.project, 200)}`] : []),
        ...row.problems.map((p) => `! ${safe(p, 160)}`),
        "Enter compares the record with the project on disk.",
      );
  } else if (id.startsWith("artifact.")) {
    const artifactId = id.slice(9);
    const row =
      i.inventory.state === "ready"
        ? i.inventory.value.artifacts.find((a) => a.id === artifactId)
        : undefined;
    if (row && !(i.selected === artifactId && i.artifact.state === "ready"))
      about.push(
        `Artifact ${row.id}`,
        `${safe(row.recipe, 60)} · ${row.lockCaptured ? "lock captured" : "source only"} · ${size(row.bytes)} · ${safe(row.createdAt, 40)}`,
      );
    if (i.selected === artifactId) {
      const a = i.artifact;
      if (a.state === "loading") about.push("Reading the record…");
      else if (a.state === "error") status.push(...failure(a.code, a.message));
      else if (a.state === "ready") {
        const r = a.value;
        const bad = r.files.filter((f) => f.blob !== "present");
        about.push(
          `Package ${safe(r.name, 64)} · ${safe(r.app, 20)} · adapter ${safe(r.adapter, 20)} · generator ${safe(r.generatorVersion, 20)}`,
          `Plan ${r.planId.slice(0, 12)} · ${r.files.length} files · ${r.files.filter((f) => f.executable).length} executable`,
          r.lockCaptured
            ? `Lock captured (sha256 ${r.lockDigest?.slice(0, 12)})`
            : "No dependency lock captured.",
          `Evidence for this artifact: ${safe(r.evidence.label, 140)}`,
          safe(r.evidence.detail, 220),
          ...(r.evidence.stages.length
            ? [
                `Stages: ${r.evidence.stages.map((s) => `${s.stage} ${s.status}`).join(", ")}`,
              ]
            : []),
          ...(r.files.length > FILE_ROWS
            ? [`Listing the first ${FILE_ROWS} of ${r.files.length} files.`]
            : []),
        );
        if (bad.length)
          status.push(
            `✗ ${bad.length} blob(s) missing or invalid; replay and export would be refused.`,
          );
      }
    } else about.push("Enter reads this artifact's record.");
  } else if (id.startsWith("file.")) {
    const file =
      i.artifact.state === "ready"
        ? i.artifact.value.files[Number(id.slice(5))]
        : undefined;
    if (file) {
      about.push(
        `${safe(file.path, 200)}`,
        `${size(file.bytes)} · ${file.executable ? "executable" : "not executable"} · blob ${file.blob}`,
        `sha256 ${file.sha256}`,
      );
      const p = i.preview;
      if (i.previewPath === file.path && p.state === "ready") {
        if (p.value.kind === "text")
          about.push(
            "Preview (not executed):",
            ...p.value.lines.map((l) => `│ ${l}`),
          );
        else if (p.value.kind === "binary")
          about.push("Binary content: not shown.");
        else about.push("Too large to preview.");
        if (p.value.truncated) about.push("… (preview truncated)");
      } else if (i.previewPath === file.path && p.state === "loading")
        about.push("Reading…");
      else if (i.previewPath === file.path && p.state === "error")
        status.push(...failure(p.code, p.message));
      else about.push("Enter shows a bounded preview of the verified bytes.");
    }
  } else if (id === "inspect.exportPath" || id === "inspect.export")
    about.push(
      "Exports this artifact and its blobs to a new folder you name. Typing a path reads nothing; Review export checks the destination and writes nothing.",
    );
  else if (id.startsWith("inspect.replay"))
    about.push(
      "Replays the captured source into a new folder. Leave the folder empty to use the output folder from Setup. Typing reads nothing; Review replay writes nothing.",
      "The captured package name is kept even if the folder name differs.",
    );
  else
    about.push("Select an item. Nothing is read until you press Enter on it.");
  return { about, status };
}

const h12 = (hash: string | null): string =>
  hash ? hash.slice(0, 12) : "absent";
const PREVIEW_ROWS = 6;
function upgradeLines(
  state: UiState,
  id: string,
): { about: string[]; status: string[] } {
  const i = state.inspect;
  const about: string[] = [];
  const status: string[] = [];
  if (i.mode === "upgrading") {
    const p = i.progress;
    about.push(
      `Applying the reviewed update to ${safe(i.upgrade?.project ?? "", 160)}.`,
      `Completed ${p?.completed.length ?? 0} of ${p?.total ?? "?"} file actions.`,
      ...(p?.completed.length
        ? [`Last: ${safe(p.completed.at(-1)!, 120)}`]
        : []),
      ...(p?.backup ? [`Recovery backup: ${safe(p.backup, 200)}`] : []),
    );
    status.push(
      i.stopRequested
        ? "Stopping after the current file action; nothing is rolled back."
        : "Esc or Ctrl+C stops at the next safe boundary; nothing is rolled back.",
    );
    return { about, status };
  }
  if (i.mode === "upgraded" && i.upgradeOutcome) {
    const o = i.upgradeOutcome;
    if (o.ok) {
      about.push(
        `Updated ${o.changed.length} files in ${safe(o.project, 160)}.`,
        `Recovery backup and progress record: ${safe(o.backup, 200)}`,
        `Run: ${o.runId}`,
        "The original completion manifest is unchanged; the managed baseline advanced after the last file.",
        "Source only: dependencies were not reinstalled and nothing was migrated or verified. Next: npm install, npm run check, npm run build.",
      );
      status.push("✓ Source updated.");
    } else {
      about.push(
        o.cancelled
          ? "Stopped at a safe boundary at your request."
          : "The update stopped partway.",
        `${o.completed.length} file action(s) completed${
          o.completed.length
            ? `: ${o.completed
                .slice(0, 6)
                .map((c) => safe(c, 60))
                .join(", ")}${o.completed.length > 6 ? "…" : ""}`
            : ""
        }.`,
        ...(o.backup
          ? [`Backup and progress record: ${safe(o.backup, 200)}`]
          : []),
        "Nothing was rolled back and the managed baseline was not advanced. Inspect the backup, then build a new review before continuing.",
      );
      status.push(...failure(o.code, o.message));
    }
    return { about, status };
  }
  const review = i.upgrade?.review;
  if (!review || review.state === "loading" || review.state === "idle") {
    about.push("Asking the engine for a review. Nothing is changed.");
    status.push("Apply stays off until the review is shown.");
    return { about, status };
  }
  if (review.state === "error") {
    status.push(...failure(review.code, review.message));
    about.push("Back, then check the project folder and the target artifact.");
    return { about, status };
  }
  const v = review.value;
  const c = v.counts;
  status.push(
    `Review ${v.plan.id.slice(0, 12)}: ${c.write} write · ${c.remove} remove · ${c.conflict} conflict · ${v.rows.filter((r) => r.explicitKeep).length} kept by you · ${v.unchanged} unchanged`,
  );
  if (v.blockers.length)
    status.push(
      "✗ Manual migration required:",
      ...v.blockers.map((b) => safe(b, 200)),
    );
  if (v.conflicts.length)
    status.push(
      `✗ ${v.conflicts.length} conflict(s): press Enter on each file to keep your local copy.`,
    );
  status.push(
    v.canApply
      ? "✓ Apply writes exactly this review: source only, no install, migration or verification."
      : "Apply is unavailable until blockers and conflicts are resolved.",
  );
  if (id.startsWith("up.file.")) {
    const row = v.rows.find((r) => `up.file.${r.path}` === id);
    if (row) {
      about.push(
        `${row.explicitKeep ? "kept (your choice)" : row.action} ${safe(row.path, 160)}`,
        `base ${h12(row.base)} · local ${h12(row.before)} · target ${h12(row.after)}`,
        row.explicitKeep
          ? "Enter removes your keep-local choice and rebuilds the review."
          : "Enter keeps your local copy and rebuilds the review.",
      );
      if (row.preview) {
        for (const [label, text] of [
          ["Base", row.preview.base],
          ["Local", row.preview.local],
          ["Target", row.preview.target],
        ] as const) {
          if (!text) {
            about.push(`${label}: (none)`);
            continue;
          }
          about.push(
            `${label}${text.controlsRemoved ? " (control sequences removed from this display)" : ""}:`,
            ...text.lines.slice(0, PREVIEW_ROWS).map((l) => `│ ${l}`),
          );
          if (text.lines.length > PREVIEW_ROWS || text.truncated)
            about.push(
              "│ … (not all lines are shown; this is not a full diff)",
            );
        }
      } else if (row.note) about.push(row.note);
    }
  } else
    about.push(
      "Back leaves without changing anything. Each row is one file the review would write, remove or keep. Enter on a row keeps your local copy and rebuilds the review with the engine.",
    );
  return { about, status };
}
