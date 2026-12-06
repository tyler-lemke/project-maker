import { analyzeIntent, type FeatureId } from "../domain/intent.js";
import { applyPolicies, enforceAdapter } from "../domain/policy.js";
import type { Profile } from "../domain/profile.js";
import type { Recommendation, Topology } from "../domain/recommend.js";
import type { AdapterId } from "../setup/contracts.js";
import { requirePackMatches } from "../setup/planner.js";
import { defaultAdapter } from "../setup/registry.js";
import { describeEvidence, type EvidencePresentation } from "./evidence.js";
import { controllingFields, knownFailure } from "./failures.js";
import type { IntentDraft } from "./intent.js";

export interface Alternative {
  /** Stable across calls; safe as a focus or selection identity. */
  id: "current" | "architecture:thin" | "architecture:modular";
  tradeoff: string;
  /** The only requested fields this choice changes. Apply it as a normal edit. */
  patch: { profile?: Partial<Pick<Profile, "architecture">> };
  adapter: AdapterId;
  features: FeatureId[];
  recommendation: Recommendation;
  topology: Topology;
  /** Policy reasons followed by analysis notes. */
  considerations: string[];
  /** Plain-language tradeoffs. Deliberately free of prices, capacities and scores. */
  explanation: Explanation;
  /**
   * Conflicts with literal inputs the user loaded (a template pack for another
   * recipe). The choice stays selectable; the conflict is shown, not removed.
   */
  conflicts: { code: string; message: string; fields: string[] }[];
  /** Prospective fit only; evidence is a separate fact scoped to the recipe. */
  evidence: EvidencePresentation;
}
export interface Explanation {
  boundaries: string;
  deployment: string;
  operations: string;
  costDrivers: string;
}
const explanations: Record<Topology, Explanation> = {
  thin: {
    boundaries: "One codebase with few internal boundaries.",
    deployment: "One deployable application.",
    operations: "One team owns releases, data and incidents.",
    costDrivers:
      "One runtime and one database; hosting follows traffic and stored data, not team structure.",
  },
  modular: {
    boundaries:
      "Explicit domain modules whose import boundaries are enforced by checks.",
    deployment: "Still one deployable application.",
    operations:
      "The same operating model as thin; module changes need boundary review.",
    costDrivers:
      "The same hosting footprint as thin; the cost is discipline, not infrastructure.",
  },
  microservices: {
    boundaries: "Independently deployed services behind a gateway.",
    deployment: "Several deployables plus a gateway.",
    operations:
      "Each service needs its own release, monitoring and incident ownership.",
    costDrivers:
      "Per-service hosting, networking and observability add recurring cost and operating effort.",
  },
  client: {
    boundaries:
      "A client application; any shared data lives in a separate backend.",
    deployment:
      "A static site or app artifact, plus a separately hosted backend when data is shared.",
    operations:
      "Release the client; operate the backend separately if there is one.",
    costDrivers:
      "Static or store hosting for the client; a backend adds a server and a database.",
  },
};
export interface ExcludedAlternative {
  id: Alternative["id"];
  tradeoff: string;
  code: string;
  message: string;
  fields: string[];
}
export interface AlternativesResult {
  /** At most three, in a fixed order, deduplicated by effective identity. */
  alternatives: Alternative[];
  /** Known incompatibilities, explained. Unexpected exceptions are not here. */
  excluded: ExcludedAlternative[];
}

const candidates = (draft: IntentDraft) => {
  const all: Pick<Alternative, "id" | "tradeoff" | "patch">[] = [
    { id: "current", tradeoff: "Current recommendation", patch: {} },
  ];
  if (["web", "api"].includes(draft.profile.app))
    for (const architecture of ["thin", "modular"] as const)
      all.push({
        id: `architecture:${architecture}`,
        tradeoff:
          architecture === "thin"
            ? "One deployable application, fewer internal boundaries"
            : "One deployable application with explicit domain modules",
        patch: { profile: { architecture } },
      });
  return all;
};

/**
 * Compare viable choices under the same requirements and policies as
 * planning, using the shared intent analysis. A known incompatibility
 * excludes a choice with an explanation; any other exception propagates.
 */
export function alternativesFor(draft: IntentDraft): AlternativesResult {
  const alternatives: Alternative[] = [];
  const excluded: ExcludedAlternative[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates(draft)) {
    const failure = knownFailure(() => {
      const profile = { ...draft.profile, ...candidate.patch.profile };
      const policy = applyPolicies(profile, draft.catalog, [...draft.policies]);
      const analysis = analyzeIntent(
        policy.profile,
        policy.catalog,
        draft.requirements,
        [...draft.features],
      );
      let adapter: AdapterId = analysis.adapter ?? defaultAdapter(profile.app);
      const denied = knownFailure(() =>
        enforceAdapter(adapter, [...draft.policies]),
      );
      if (denied) {
        // A requirement-selected adapter cannot be replaced; a default can.
        if (analysis.adapter) throw denied;
        enforceAdapter("builtin", [...draft.policies]);
        adapter = "builtin";
      }
      // What generation would actually produce: one recipe on one adapter.
      // (The Next recipe renders the same project for thin and modular.)
      const key = `${analysis.recommendation.recipe}|${adapter}`;
      if (seen.has(key)) return;
      seen.add(key);
      const conflicts = [];
      const pack = knownFailure(() =>
        requirePackMatches(draft.pack, analysis.recommendation.recipe),
      );
      if (pack)
        conflicts.push({
          code: pack.code,
          message: pack.message,
          fields: controllingFields(pack),
        });
      alternatives.push({
        ...candidate,
        adapter,
        features: analysis.features,
        recommendation: analysis.recommendation,
        topology: analysis.recommendation.topology,
        considerations: [...policy.reasons, ...analysis.considerations],
        explanation: explanations[analysis.recommendation.topology],
        conflicts,
        evidence: describeEvidence(
          draft.snapshot,
          analysis.recommendation.recipe,
        ),
      });
    });
    if (failure)
      excluded.push({
        id: candidate.id,
        tradeoff: candidate.tradeoff,
        code: failure.code,
        message: failure.message,
        fields: controllingFields(failure),
      });
  }
  return { alternatives, excluded };
}
