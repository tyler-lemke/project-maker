import type { SetupEvidence, VersionSnapshot } from "../setup/contracts.js";
import { evidenceStatus } from "../setup/snapshots.js";
import type { Runtime } from "../setup/contracts.js";
import { evidenceStages } from "../setup/contracts.js";
import { planScope, setupPlan } from "../setup/planner.js";
import { SETUP_SUITE } from "../setup/registry.js";
import { runtimeIdentity } from "../setup/runner.js";
import { inspectVerified } from "../setup/snapshots.js";
import { unobservedStages } from "../setup/verify.js";
import { knownFailure } from "./failures.js";
import { analyzeDraft, type IntentDraft } from "./intent.js";

export interface EvidencePresentation {
  /**
   * not-assessed: nothing was read. bundled-pins and unverified-candidate are
   * version metadata only. promoted is the only status backed by executed
   * checks, and only for its own scope.
   */
  status: "not-assessed" | "bundled-pins" | "unverified-candidate" | "promoted";
  label: string;
  detail: string;
  scope?: NonNullable<SetupEvidence["scope"]>;
  testedAt?: string;
}

/** Describe what a snapshot does and does not prove, without upgrading it. */
export function describeEvidence(
  snapshot?: VersionSnapshot,
  /** Restrict promoted evidence to one recipe; other recipes get no credit. */
  recipe?: string,
): EvidencePresentation {
  if (!snapshot)
    return {
      status: "not-assessed",
      label: "Not assessed",
      detail:
        "No snapshot or evidence was read. Nothing here is verified for a runtime.",
    };
  if (
    snapshot.verification === "verified" &&
    snapshot.evidence &&
    recipe !== undefined &&
    snapshot.evidence.scope?.recipe !== recipe
  )
    return {
      status: "not-assessed",
      label: "No promoted evidence for this recipe",
      detail: `Promoted evidence exists only for ${snapshot.evidence.scope?.recipe ?? "another scope"}; it does not apply here.`,
    };
  if (snapshot.verification === "verified" && snapshot.evidence)
    return {
      status: "promoted",
      label: evidenceStatus(snapshot.evidence),
      detail:
        "Checks ran for this exact recipe, runtime and policy scope. Any other input, runtime or later dependency change is unverified. Browser, native and live-database behavior is covered only where its stage passed.",
      ...(snapshot.evidence.scope ? { scope: snapshot.evidence.scope } : {}),
      testedAt: snapshot.evidence.checkedAt,
    };
  if (snapshot.source === "bundled")
    return {
      status: "bundled-pins",
      label: "Bundled catalog version pins",
      detail:
        "Reviewed pins shipped with the catalog. They are not proof that any creator, install, build or runtime check succeeded.",
    };
  return {
    status: "unverified-candidate",
    label: `Unverified candidate discovered ${snapshot.checkedAt}`,
    detail:
      "Registry metadata was compatible by declared ranges only. No creator, install, build or runtime check ran for it.",
  };
}

// ---- scoped assessment ---------------------------------------------------

export interface StageView {
  stage: string;
  status: "passed" | "failed" | "unavailable" | "omitted" | "not-run";
  detail: string;
}
export interface EvidenceAssessment {
  /**
   * none: nothing recorded. unreadable: a record exists but is damaged or
   * stale (not an observed failure). not-applicable: valid evidence for a
   * different scope. applicable: it matches this exact project and runtime.
   */
  status: "none" | "unreadable" | "not-applicable" | "applicable";
  label: string;
  /** Specific mismatches; empty only for applicable evidence. */
  reasons: string[];
  /** Observed stages. Informational only unless the status is applicable. */
  stages: StageView[];
  presentation: EvidencePresentation;
  checkedAt?: string;
}

const none = (label: string, reasons: string[]): EvidenceAssessment => ({
  status: "none",
  label,
  reasons,
  stages: [],
  presentation: describeEvidence(),
});

/**
 * Read the recorded promotion for this catalog policy (a bounded local read,
 * performed only when asked) and decide whether it applies to this exact
 * project: recipe, adapter, storage, tier, full input scope, suite and the
 * current runtime must all match. Evidence for another feature, runtime or
 * recipe never earns an applicable label.
 */
export async function assessEvidence(
  draft: IntentDraft,
  cache?: string,
): Promise<EvidenceAssessment> {
  const effective = (() => {
    try {
      return analyzeDraft(draft);
    } catch {
      return undefined;
    }
  })();
  if (!effective)
    return none("Not assessed", [
      "The current choices are invalid, so no scope can be compared.",
    ]);
  const found = await inspectVerified(effective.effective.catalog, cache);
  if (found.status === "none")
    return none("No promoted evidence recorded", [
      "No verified snapshot is recorded for this catalog and policy in this cache. Evidence for other catalogs does not apply.",
    ]);
  if (found.status === "unreadable")
    return {
      status: "unreadable",
      label: "Evidence record unreadable",
      reasons: [
        `The recorded promotion could not be read (${found.reason}). This is a damaged or stale record, not an observed failure.`,
      ],
      stages: [],
      presentation: describeEvidence(),
    };
  const { snapshot } = found;
  const evidence = snapshot.evidence;
  const rec = effective.analysis.recommendation;
  const presentation = describeEvidence(snapshot, rec.recipe);
  if (!evidence?.scope)
    return {
      status: "none",
      label: "No scoped evidence",
      reasons: ["The recorded snapshot carries no evidence scope."],
      stages: [],
      presentation,
    };
  const reasons: string[] = [];
  if (!found.catalogMatches)
    reasons.push("The evidence was produced for a different catalog policy.");
  const { runtime } = await runtimeIdentity();
  const diff = (Object.keys(runtime) as (keyof Runtime)[])
    .filter((k) => evidence.runtime[k] !== runtime[k])
    .map(
      (k) => `${k} ${evidence.runtime[k]} (evidence) vs ${runtime[k]} (now)`,
    );
  if (diff.length) reasons.push(`Different runtime: ${diff.join(", ")}.`);
  if (evidence.suite !== SETUP_SUITE)
    reasons.push(`Different check suite: ${evidence.suite} vs ${SETUP_SUITE}.`);
  const scope = evidence.scope;
  if (scope.recipe !== rec.recipe)
    reasons.push(
      `Evidence is for recipe ${scope.recipe}; this project is ${rec.recipe}.`,
    );
  if (scope.app !== draft.profile.app)
    reasons.push(
      `Evidence is for a ${scope.app} project; this is ${draft.profile.app}.`,
    );
  if (scope.storage !== rec.storage)
    reasons.push(
      `Evidence used ${scope.storage} storage; this project uses ${rec.storage}.`,
    );
  if (scope.qualityTier !== rec.qualityTier)
    reasons.push(
      `Evidence is for the ${scope.qualityTier} tier; this project is ${rec.qualityTier}.`,
    );
  // Auto adopts the evidence's adapter on the verified channel unless a
  // requirement (SSR) forces one; an explicit choice is taken as given.
  let adapter = scope.adapter;
  if (draft.adapter !== "auto") adapter = draft.adapter;
  else if (effective.analysis.adapter) adapter = effective.analysis.adapter;
  if (scope.adapter !== adapter)
    reasons.push(
      `Evidence used the ${scope.adapter} adapter; this project would use ${adapter}.`,
    );
  // The full input scope: profile, requirements, features, policies, layers, pack.
  let inputs: string | undefined;
  try {
    const plan = await setupPlan(
      effective.effective.profile,
      effective.effective.catalog,
      {
        adapter,
        snapshot,
        requirements: effective.effective.requirements,
        features: effective.analysis.features,
        policies: [...draft.policies],
        ...(draft.pack ? { pack: draft.pack } : {}),
        runtime,
      },
    );
    inputs = planScope(plan).inputs;
  } catch (error) {
    reasons.push(
      `The scope cannot be computed for this project (${error instanceof Error ? error.message : String(error)}).`,
    );
  }
  if (inputs && inputs !== scope.inputs)
    reasons.push(
      "The profile, requirements, features, policies, layers or template pack differ from those the evidence covers.",
    );
  const stages: StageView[] = evidenceStages.map((stage) => {
    const result = evidence.results.find((r) => r.stage === stage);
    return result
      ? { stage, status: result.status, detail: result.detail }
      : {
          stage,
          status: "not-run",
          detail: "No result was recorded for this stage.",
        };
  });
  const applicable = reasons.length === 0;
  return {
    status: applicable ? "applicable" : "not-applicable",
    label: applicable
      ? presentation.label
      : "Promoted evidence does not apply to this project",
    reasons,
    stages,
    presentation,
    checkedAt: evidence.checkedAt,
  };
}

export interface OutlookItem {
  stage: string;
  status: "unavailable" | "omitted";
  detail: string;
}
/**
 * Stages that will not be observed for this project even after a verified
 * generation, shown before anything is created. Mirrors the verifier.
 */
export function verificationOutlook(draft: IntentDraft): OutlookItem[] {
  let analysis: ReturnType<typeof analyzeDraft> | undefined;
  knownFailure(() => {
    analysis = analyzeDraft(draft);
  });
  if (!analysis) return [];
  const { analysis: a } = analysis;
  const items: OutlookItem[] = unobservedStages({
    app: draft.profile.app,
    storage: a.recommendation.storage,
  }).map((s) => ({ stage: s.stage, status: s.status, detail: s.detail }));
  if (a.adapter === "next" || a.features.includes("auth"))
    items.unshift({
      stage: "http",
      status: "unavailable",
      detail:
        "SSR/auth requires its browser or live PostgreSQL integration environment; SQLite is not a substitute",
    });
  return items;
}
