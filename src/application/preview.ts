import {
  featureIds,
  type FeatureId,
  type Requirements,
} from "../domain/intent.js";
import { ProjectError } from "../domain/errors.js";
import type { PolicyAdjustment } from "../domain/policy.js";
import type { Profile } from "../domain/profile.js";
import type { Recommendation } from "../domain/recommend.js";
import type { AdapterId } from "../setup/contracts.js";
import {
  adapters,
  requireRequiredAdapter,
  requireSsrForNext,
} from "../setup/registry.js";
import { requirePackMatches, requireSnapshotPins } from "../setup/planner.js";
import { controllingFields, knownFailure } from "./failures.js";
import {
  analyzeDraft,
  type AdapterChoice,
  type Channel,
  type IntentDraft,
} from "./intent.js";
import {
  channelFailure,
  checkAdapter,
  chooseSetup,
  type SetupChoice,
} from "./setup-choice.js";

export interface FeatureReason {
  id: FeatureId;
  source: "explicit" | "implied";
  reason: string;
}
export interface AdapterOption {
  id: AdapterId;
  title: string;
  viable: boolean;
  selected: boolean;
  reason?: string;
}
export interface ChannelOption {
  id: Channel;
  viable: boolean;
  selected: boolean;
  reason?: string;
}
export interface PreviewValid {
  status: "valid";
  inputRevision: number;
  /** Exactly what the user asked for; policies never rewrite it. */
  requested: {
    profile: Profile;
    requirements: Requirements;
    features: FeatureId[];
    adapter: AdapterChoice;
    channel: Channel;
  };
  /** What generation would use after policies and implied dependencies. */
  effective: {
    profile: Profile;
    features: FeatureId[];
    pins: Record<string, string>;
  };
  recommendation: Recommendation;
  /** Why each effective feature is present. */
  featureReasons: FeatureReason[];
  /** Every value a policy changed, with the policy responsible. */
  adjustments: PolicyAdjustment[];
  policyReasons: string[];
  /** Present when a policy floor raised the requested quality. */
  qualityFloor?: { requested: number; effective: number; reasons: string[] };
  setup: {
    /** Prospective: a promoted verified setup may choose its own adapter when resolved. */
    adapter: SetupChoice;
    /** The adapter the requirements force (SSR needs Next), if any. */
    required?: AdapterId;
    adapters: AdapterOption[];
    channels: ChannelOption[];
  };
  /** Preview reads no snapshot, cache or evidence; none is claimed. */
  evidence: { status: "not-assessed"; detail: string };
}
export interface PreviewInvalid {
  status: "invalid";
  inputRevision: number;
  code: string;
  message: string;
  /** Stable identifiers of the draft fields that control the failure. */
  fields: string[];
}
export type PreviewResult = PreviewValid | PreviewInvalid;

const NOT_ASSESSED =
  "Capabilities are prospective. Preview reads no snapshot, cache or promoted evidence; resolve discovers versions and promoted evidence is read only on request. No input implies measured capacity.";

/**
 * Validate and explain a draft without any effect: no filesystem, network,
 * process, environment or terminal access. Known incompatibilities come back
 * as a tagged invalid result; any other exception is a defect and propagates.
 */
export function previewDraft(draft: IntentDraft): PreviewResult {
  let valid: PreviewValid | undefined;
  const failure = knownFailure(() => {
    valid = buildPreview(draft);
  });
  if (valid) return valid;
  return {
    status: "invalid",
    inputRevision: draft.inputRevision,
    code: failure!.code,
    message: failure!.message,
    fields: controllingFields(failure!),
  };
}

/** The recommendation the UI shows: policy reasons precede analysis notes. */
export function previewRecommendation(draft: IntentDraft): Recommendation {
  const preview = previewDraft(draft);
  if (preview.status === "invalid")
    throw new ProjectError(preview.code, preview.message);
  return preview.recommendation;
}

function buildPreview(draft: IntentDraft): PreviewValid {
  const { effective, analysis } = analyzeDraft(draft);
  const choice = chooseSetup(draft, analysis);
  requireSsrForNext(choice.adapter, effective.requirements);
  requireRequiredAdapter(analysis.adapter, choice.adapter);
  // Applicability of loaded inputs is checked here too, so it shows before Resolve.
  requirePackMatches(draft.pack, analysis.recommendation.recipe);
  if (draft.snapshot) requireSnapshotPins(draft.snapshot, effective.pins);
  const explicit = new Set<string>(draft.features);
  const featureReasons: FeatureReason[] = analysis.features.map((id) => ({
    id,
    source: explicit.has(id) ? "explicit" : "implied",
    reason: explicit.has(id)
      ? "Selected explicitly."
      : (analysis.implied.find((i) => i.id === id)?.reason ??
        "Required by another selection."),
  }));
  const floors = effective.adjustments.filter((a) => a.field === "quality");
  return {
    status: "valid",
    inputRevision: draft.inputRevision,
    requested: {
      profile: draft.profile,
      requirements: draft.requirements,
      features: [...draft.features].sort(
        (a, b) => featureIds.indexOf(a) - featureIds.indexOf(b),
      ),
      adapter: draft.adapter,
      channel: draft.channel,
    },
    effective: {
      profile: effective.profile,
      features: analysis.features,
      pins: effective.pins,
    },
    recommendation: analysis.recommendation,
    featureReasons,
    adjustments: effective.adjustments,
    policyReasons: effective.reasons,
    ...(floors.length
      ? {
          qualityFloor: {
            requested: draft.profile.quality,
            effective: effective.profile.quality,
            reasons: floors.map((f) => f.reason),
          },
        }
      : {}),
    setup: {
      adapter: choice,
      ...(analysis.adapter ? { required: analysis.adapter } : {}),
      adapters: adapters.map((a) => {
        const reason = knownFailure(() => {
          checkAdapter(draft, a.id);
          requireSsrForNext(a.id, effective.requirements);
          requireRequiredAdapter(analysis.adapter, a.id);
        })?.message;
        return {
          id: a.id,
          title: a.title,
          viable: reason === undefined,
          selected: a.id === choice.adapter,
          ...(reason ? { reason } : {}),
        };
      }),
      channels: (["verified", "fresh"] as const).map((id) => {
        const reason = channelFailure(id, draft);
        return {
          id,
          viable: reason === undefined,
          selected: id === draft.channel,
          ...(reason ? { reason } : {}),
        };
      }),
    },
    evidence: { status: "not-assessed", detail: NOT_ASSESSED },
  };
}
