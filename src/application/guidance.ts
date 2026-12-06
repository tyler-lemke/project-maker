import { analyzeIntent, featureIds, type FeatureId } from "../domain/intent.js";
import { applyPolicies } from "../domain/policy.js";
import type { AdapterId } from "../setup/contracts.js";
import { adapters } from "../setup/registry.js";
import { featureRegistry } from "../templates/features.js";
import { knownFailure } from "./failures.js";
import {
  editDraft,
  effectiveExecution,
  type DraftEdit,
  type IntentDraft,
} from "./intent.js";
import { previewDraft } from "./preview.js";

const HINTS: Record<string, string> = {
  SSR_APP_CONFLICT:
    "Set Application to Full-stack web, or return rendering to spa.",
  SSR_TOPOLOGY_CONFLICT:
    "Choose a thin or modular architecture, or return rendering to spa.",
  BACKEND_APP_CONFLICT:
    "Remove the backend feature, or set Application to Mobile or Static.",
  FEATURE_BACKEND_REQUIRED:
    "Add the backend feature, or set Application to Full-stack web or HTTP API.",
  FEATURE_TOPOLOGY_UNSUPPORTED:
    "Choose a thin or modular architecture, or remove the server modules.",
  NATIVE_AUTH_UNSUPPORTED:
    "Remove auth and uploads, or choose a web, API or static application.",
  BACKEND_TOPOLOGY_UNSUPPORTED:
    "Choose an architecture that allows a single backend monolith.",
  SYNC_UNSUPPORTED: "Choose online connectivity, or keep data on the device.",
  OFFLINE_SERVER_UNSUPPORTED:
    "Choose online connectivity, or a mobile or static application.",
  POLICY_ADAPTER_DENIED:
    "Choose an adapter the policies allow, or remove the restricting policy.",
  POLICY_CHANNEL_DENIED:
    "Choose an allowed channel, or remove the restricting policy.",
  POLICY_PIN_CONFLICT:
    "Remove or reorder one of the policies that pin the same package.",
  PACK_RECIPE_MISMATCH:
    "Clear the template pack, or choose the recipe it targets.",
  POLICY_SNAPSHOT_CONFLICT:
    "Clear the snapshot, or remove the policy pin it does not retain.",
  SSR_REQUIRED: "Set rendering to ssr, or choose Auto or another adapter.",
  REQUIREMENT_ADAPTER_CONFLICT:
    "Choose Auto or the Next.js adapter, or return rendering to spa.",
  UNSUPPORTED_ADAPTER:
    "Choose Auto or an adapter that supports this application type.",
};
/** A plain corrective edit for a known incompatibility. */
export function correctiveHint(code: string): string | undefined {
  return HINTS[code];
}

export interface FeatureRow {
  id: FeatureId;
  description: string;
  requires: readonly string[];
  /** explicit: chosen by the user. implied: included because something else needs it. */
  state: "explicit" | "implied" | "off";
  /** Why an implied feature is present, or what depends on an explicit one. */
  reason?: string;
  /** An explicit selection cannot be removed on its own right now. */
  locked: boolean;
  lockReason?: string;
  /** Adding it now would make the project unsupported. */
  blocked?: { reason: string; fix: string | undefined; fields: string[] };
}

const analysisOf = (draft: IntentDraft) => {
  let result: ReturnType<typeof analyzeIntent> | undefined;
  knownFailure(() => {
    const effective = applyPolicies(draft.profile, draft.catalog, [
      ...draft.policies,
    ]);
    result = analyzeIntent(
      effective.profile,
      effective.catalog,
      draft.requirements,
      [...draft.features],
    );
  });
  return result;
};
const withFeatures = (draft: IntentDraft, features: FeatureId[]) =>
  editDraft(draft, { features });

/**
 * Per-feature status computed with the shared analysis, never copied rules.
 * Explicit selections stay separate from dependencies the analysis adds.
 */
export function featureRows(draft: IntentDraft): FeatureRow[] {
  const analysis = analysisOf(draft);
  const valid = previewDraft(draft).status === "valid";
  const explicit = new Set<FeatureId>(draft.features);
  return featureIds.map((id): FeatureRow => {
    const entry = featureRegistry.find((f) => f.id === id)!;
    const dependents = draft.features.filter((other) =>
      (
        featureRegistry.find((f) => f.id === other)!
          .requires as readonly string[]
      ).includes(id),
    );
    const implied = analysis?.implied.find((i) => i.id === id);
    const state: FeatureRow["state"] = explicit.has(id)
      ? "explicit"
      : analysis?.features.includes(id)
        ? "implied"
        : "off";
    const row: FeatureRow = {
      id,
      description: entry.description,
      requires: entry.requires,
      state,
      locked: false,
    };
    if (state === "implied" && implied) row.reason = implied.reason;
    if (state === "explicit") {
      const without = analysisOf(
        withFeatures(
          draft,
          draft.features.filter((f) => f !== id),
        ),
      );
      const stillRequired = without?.features.includes(id) ?? false;
      if (dependents.length) {
        row.locked = true;
        row.lockReason = `${dependents.join(" and ")} require${dependents.length > 1 ? "" : "s"} ${id}. Remove ${dependents.join(" and ")} first.`;
        row.reason = row.lockReason;
      } else if (stillRequired) {
        row.locked = true;
        row.lockReason =
          without?.implied.find((i) => i.id === id)?.reason ??
          `${id} is required by the current requirements.`;
        row.reason = row.lockReason;
      }
    }
    if (state !== "explicit" && state !== "implied" && valid) {
      const trial = previewDraft(withFeatures(draft, [...draft.features, id]));
      if (trial.status === "invalid")
        row.blocked = {
          reason: trial.message,
          fix: correctiveHint(trial.code),
          fields: trial.fields,
        };
    }
    return row;
  });
}

/**
 * Toggle one explicit selection. Removing never drops a dependency that is
 * still required; adding never creates an unsupported combination. Either way
 * the reason is returned instead of a silent change.
 */
export function toggleFeature(
  draft: IntentDraft,
  id: FeatureId,
): { edit: DraftEdit } | { rejected: string } {
  const row = featureRows(draft).find((r) => r.id === id)!;
  if (row.state === "explicit") {
    if (row.locked) return { rejected: row.lockReason! };
    return { edit: { features: draft.features.filter((f) => f !== id) } };
  }
  if (row.blocked)
    return {
      rejected: [row.blocked.reason, row.blocked.fix].filter(Boolean).join(" "),
    };
  return { edit: { features: [...draft.features, id] } };
}

/** The controlling fields and corrective edit for a failed preview. */
export function problemGuidance(
  draft: IntentDraft,
):
  | { code: string; message: string; fields: string[]; fix?: string }
  | undefined {
  const preview = previewDraft(draft);
  if (preview.status === "valid") return undefined;
  const fix = correctiveHint(preview.code);
  return {
    code: preview.code,
    message: preview.message,
    fields: preview.fields,
    ...(fix ? { fix } : {}),
  };
}

export interface SetupDisclosure {
  /** Downloaded and executed before any source exists. */
  creator: string;
  /** Application dependencies, which are separate from the creator. */
  dependencies: string;
  verification: string;
  metadata: string;
}
/** Separates creator/tool downloads from application dependency installation. */
export function setupDisclosure(
  draft: IntentDraft,
  adapter: AdapterId,
): SetupDisclosure {
  const entry = adapters.find((a) => a.id === adapter);
  const execution = effectiveExecution(draft.execution);
  return {
    creator: entry?.creator
      ? `Downloads and runs ${entry.creator.package} ${entry.creator.range}; its code executes.`
      : "No creator: the built-in source renderer runs offline.",
    dependencies: execution.install
      ? `Installs application dependencies with npm${draft.execution.verify && !draft.execution.install ? " (implied by verify)" : ""}.`
      : "Application dependencies are not installed.",
    verification: execution.verify
      ? "Runs checks, build and applicable probes. Browser, native and live-database stages stay unavailable unless provided."
      : "No verification is run.",
    metadata:
      draft.channel === "fresh"
        ? draft.offline
          ? "Uses cached package metadata only."
          : "Resolves package metadata once at Resolve; the result stays an unverified candidate."
        : "Uses frozen versions; no metadata lookup.",
  };
}

/** A setting combination that cannot run, independent of the project itself. */
export function executionProblem(draft: IntentDraft): string | undefined {
  if (draft.execution.databaseEnv && !draft.execution.verify)
    return "A verification env file needs Verify turned on (it is used only for live verification).";
  return undefined;
}
