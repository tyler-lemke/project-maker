import {
  correctiveHint,
  featureRows,
  setupDisclosure,
} from "../application/guidance.js";
import type { IntentDraft } from "../application/intent.js";
import { describeEvidence } from "../application/evidence.js";
import { describeRecipe } from "../application/recipes.js";
import { executionLines } from "./execution-detail.js";
import { inspectLines } from "./inspect-detail.js";
import { reviewLines } from "./review-detail.js";
import { focusedControl, type UiState } from "./state.js";
import { clipCells } from "./text.js";
import { inputKinds, type LoadKind } from "./controls.js";

const REQUIREMENT_HELP: Record<string, string> = {
  rendering:
    "spa is a client-rendered app; ssr selects the server-rendered Next.js recipe (web only).",
  connectivity:
    "online needs a connection; local-first keeps data on the device and cannot be shared.",
  sharing:
    "device keeps data on each device; shared needs a backend, which client apps receive as a module.",
  workload: "Shapes guidance only; batch work suggests the jobs module.",
  concurrency:
    "Simultaneous activity, independent of monthly customers. 1,000 or more adds load-test guidance.",
  budget: "minimal adds a cost note for separate services; flexible does not.",
  experience: "beginner adds a caution about operating independent services.",
  reliability:
    "redundant adds backup and recovery guidance; independent of tooling quality.",
};
const policyLine = (policy: IntentDraft["policies"][number]): string => {
  const parts = [
    policy.minimumQuality !== undefined
      ? `quality ≥ ${policy.minimumQuality}`
      : "",
    policy.preferredArchitecture
      ? `prefers ${policy.preferredArchitecture}`
      : "",
    policy.allowedAdapters
      ? `adapters ${policy.allowedAdapters.join("/")}`
      : "",
    policy.allowedChannels
      ? `channels ${policy.allowedChannels.join("/")}`
      : "",
    ...Object.entries(policy.versions ?? {}).map(([k, v]) => `pin ${k}@${v}`),
  ].filter(Boolean);
  return `${policy.id}: ${parts.join(", ") || "no constraints"}`;
};
const short = (ref?: { sha256: string; id?: string; path: string }) =>
  ref
    ? `${ref.id ? `${ref.id} · ` : ""}sha256 ${ref.sha256.slice(0, 12)} · ${ref.path}`
    : undefined;

/**
 * What the detail pane says about the focused control and the current
 * result. Pure text only: every value comes from the draft, the shared
 * preview and the registries, and no file or credential content is read.
 */
export function detailLines(
  state: UiState,
  budget = 16,
): {
  about: string[];
  status: string[];
  tail?: boolean;
} {
  if (state.screen === "inspect") return inspectLines(state);
  if (state.screen === "review" && state.execution)
    return executionLines(state, budget);
  if (state.screen === "review" && state.resolution) return reviewLines(state);
  const { draft, preview } = state;
  const control = focusedControl(state);
  const lines: string[] = [];
  const status: string[] = [];
  const id = control?.id ?? "";
  if (state.screen === "compare") {
    const alt = state.alternatives.alternatives.find(
      (a) => `alt.${a.id}` === id,
    );
    if (alt) {
      lines.push(
        alt.tradeoff,
        alt.id === "current"
          ? "This is what you have now."
          : "Enter chooses it: it changes only the architecture.",
      );
      if (alt.conflicts.length)
        lines.push(
          `Conflicts with your loaded input: ${alt.conflicts.map((c) => c.message).join(" ")} Still selectable; nothing is removed.`,
        );
      lines.push(
        `${alt.explanation.boundaries} ${alt.explanation.deployment}`,
        `Operations: ${alt.explanation.operations}`,
        `Cost drivers: ${alt.explanation.costDrivers}`,
        `${alt.recommendation.stack.join(" + ")} · storage ${alt.recommendation.storage} · hosting ${alt.recommendation.hosting} · adapter ${alt.adapter}`,
        `Features: ${alt.features.join(", ") || "none"}`,
        `Evidence: ${alt.evidence.label}`,
        ...alt.considerations.slice(0, 2),
      );
    }
    for (const excluded of state.alternatives.excluded)
      lines.push(
        `Excluded: ${excluded.tradeoff}: ${excluded.message}${excluded.fields.length ? ` (${excluded.fields.join(", ")})` : ""}${correctiveHint(excluded.code) ? ` Fix: ${correctiveHint(excluded.code)}` : ""}`,
      );
    if (
      !state.alternatives.alternatives.length &&
      !state.alternatives.excluded.length
    )
      lines.push("No alternatives apply to this project.");
  } else if (state.screen === "recipe") {
    const recipe =
      state.recipeId ??
      (preview.status === "valid" ? preview.recommendation.recipe : undefined);
    if (recipe) {
      const d = describeRecipe(recipe, draft.catalog, draft.snapshot);
      // Three separate facts: prospective fit, version metadata, execution evidence.
      lines.push(
        `Fit: ${preview.status === "valid" && preview.recommendation.recipe === recipe ? "this is your current recipe" : "not your current recipe"}`,
        `Versions: ${describeEvidence(draft.snapshot, recipe).label}`,
      );
      const e = state.evidence;
      if (e.state === "idle")
        lines.push(
          "Execution evidence: not read. Enter reads one local record.",
        );
      else if (e.state === "reading")
        lines.push("Execution evidence: reading…");
      else if (e.state === "error")
        lines.push(`Execution evidence: could not be read (${e.message}).`);
      else {
        const a = e.assessment;
        lines.push(`Execution evidence: ${a.label}`, ...a.reasons.slice(0, 3));
        if (a.stages.length)
          lines.push(
            `${a.status === "applicable" ? "Stages" : "Stages (for another scope, informational)"}: ${a.stages.map((st) => `${st.stage} ${st.status}`).join(", ")}`,
          );
      }
      lines.push(
        `Not verified here: ${d.verificationLimits.map((l) => `${l.stage} (${l.status})`).join(", ")}`,
        `${d.app} · ${d.architecture} architecture · ${d.rendering} rendering`,
        `Adapters: ${d.adapters.map((a) => `${a.id}${a.creator ? ` (${a.creator.package} ${a.creator.range})` : ""}`).join(", ")}`,
        `Features: ${d.features.map((f) => `${f.id} ${f.supported ? "ok" : "no"}`).join(", ")}`,
      );
    }
  } else if (id.startsWith("feature.")) {
    const row = featureRows(draft).find((r) => r.id === id.slice(8));
    if (row) {
      lines.push(row.description);
      if (row.state === "explicit")
        lines.push(
          row.locked
            ? `Selected. Locked: ${row.lockReason}`
            : "Selected by you. Enter removes it.",
        );
      else if (row.state === "implied")
        lines.push(
          `Included, not selected: ${row.reason ?? "required by another choice"}. Enter makes it explicit.`,
        );
      else if (row.blocked)
        lines.push(
          `Unsupported here: ${row.blocked.reason}`,
          ...(row.blocked.fix ? [`Fix: ${row.blocked.fix}`] : []),
        );
      else lines.push("Not selected. Enter adds it.");
    }
  } else if (id.startsWith("req.") && REQUIREMENT_HELP[id.slice(4)])
    lines.push(
      REQUIREMENT_HELP[id.slice(4)]!,
      "r resets this field to its default (Ctrl+R on a number).",
    );
  else if (id === "req.reset")
    lines.push(
      "Resets every requirement to its default. Features and profile are unchanged.",
    );
  else if (
    ["adapter", "channel", "offline", "install", "verify"].includes(id)
  ) {
    const effective =
      preview.status === "valid" && preview.detail
        ? preview.detail.setup.adapter.adapter
        : "builtin";
    const d = setupDisclosure(draft, effective);
    lines.push(
      `Creator: ${d.creator}`,
      `Dependencies: ${d.dependencies}`,
      `Verification: ${d.verification}`,
      `Versions: ${d.metadata}`,
    );
  } else if (id === "databaseEnv" || id.startsWith("databaseEnv.")) {
    lines.push(
      "Reference only: values are never shown, stored or sent anywhere but the live verification phase.",
    );
    const ref = short(draft.provenance.verificationEnv);
    if (ref) lines.push(`Checked: ${ref}`);
    const envStatus = state.inputStatus.databaseEnv;
    if (envStatus?.message)
      lines.push(`${envStatus.state}: ${envStatus.message}`);
  } else if (["output", "cache", "npmCache"].includes(id))
    lines.push(
      "A path is only recorded now. Nothing is created or read until you resolve and create.",
    );
  else if (id.startsWith("policy:")) {
    const policy = draft.policies.find((p) => `policy:${p.id}` === id);
    if (policy)
      lines.push(
        policyLine(policy),
        "←/→ change order · x removes it. Order decides which floor and pin wins.",
      );
  } else {
    const kind = id.split(".")[0] as LoadKind;
    if ((inputKinds as readonly string[]).includes(kind)) {
      const loadStatus = state.inputStatus[kind];
      const ref = kind === "policy" ? undefined : short(draft.provenance[kind]);
      lines.push(
        kind === "policy"
          ? "Type a path, then Load adds the policy to the end of the ordered list."
          : "Type a path, then Load reads it once. Typing alone never reads a file.",
      );
      if (ref) lines.push(`Loaded: ${ref}`);
      if (loadStatus)
        lines.push(
          loadStatus.state === "loading"
            ? "Loading…"
            : `${loadStatus.state === "error" ? "Not loaded" : "Loaded"}: ${loadStatus.message ?? ""}${loadStatus.state === "error" ? ". The previous input is unchanged." : ""}`,
        );
    }
  }
  if (
    state.screen !== "shape" &&
    draft.policies.length &&
    !id.startsWith("policy:")
  )
    lines.push(`Policies: ${draft.policies.map((p) => p.id).join(" → ")}`);
  if (preview.status === "valid") {
    if (preview.qualityFloor)
      status.push(
        `Quality ${preview.qualityFloor.requested} → ${preview.qualityFloor.effective} by policy; your request is kept.`,
      );
    if (state.screen === "advanced" && preview.detail)
      status.push(
        `Preview features: ${preview.detail.featureReasons.map((f) => `${f.id} (${f.source})`).join(", ") || "none"}`,
      );
    status.push(
      `✓ ${preview.recommendation.recipe} · ${preview.recommendation.qualityTier}`,
    );
  } else {
    status.push(`✗ ${preview.code}: ${clipCells(preview.message, 110)}`);
    if (preview.fields.length)
      status.push(`Check: ${preview.fields.join(", ")}`);
    const fix = correctiveHint(preview.code);
    if (fix) status.push(`Fix: ${fix}`);
  }
  return { about: lines, status };
}
