import type { Catalog } from "../domain/catalog.js";
import { ProjectError } from "../domain/errors.js";
import {
  analyzeIntent,
  featureIds,
  parseIntent,
  parseRequirements,
  type FeatureId,
  type Requirements,
} from "../domain/intent.js";
import { canonicalJson, digest } from "../domain/json.js";
import { applyPolicies, type TeamPolicy } from "../domain/policy.js";
import { parseProfile, type Profile } from "../domain/profile.js";
import type { TemplatePack } from "../generator/pack.js";
import type { AdapterId, VersionSnapshot } from "../setup/contracts.js";
import { adapterFor, adapters } from "../setup/registry.js";

export type Channel = "verified" | "fresh";
export type AdapterChoice = AdapterId | "auto";

/** A loaded local input: where it came from and a digest of its exact bytes. */
export interface InputRef {
  path: string;
  sha256: string;
  /** Identity inside the file (catalog id, policy id), when it has one. */
  id?: string;
}
export interface Provenance {
  catalog?: InputRef;
  /** Parallel to `policies`, same order. */
  policies: InputRef[];
  requirements?: InputRef;
  pack?: InputRef;
  snapshot?: InputRef;
  /** Reference metadata for an explicit verification environment; never its values. */
  verificationEnv?: InputRef;
}
/**
 * How a generation would run. These choices never affect source-artifact
 * identity, but a change invalidates any resolved review.
 */
export interface ExecutionSettings {
  output?: string;
  cache?: string;
  npmCache?: string;
  /** Explicit choice. `verify` implies installation without clearing this. */
  install: boolean;
  verify: boolean;
  /** Path of an explicit disposable database environment file (values are never held here). */
  databaseEnv?: string;
}
export const DEFAULT_EXECUTION: ExecutionSettings = {
  install: false,
  verify: false,
};
/** What will actually happen: verifying always installs, without rewriting the request. */
export function effectiveExecution(settings: ExecutionSettings): {
  install: boolean;
  verify: boolean;
} {
  return {
    install: settings.install || settings.verify,
    verify: settings.verify,
  };
}

/**
 * The user's requested project, independent of Commander and React.
 *
 * Everything here is a *requested* value. Policy-effective values (quality
 * floors, preferred architecture, version pins) and implied features are
 * derived from it on demand by `effectiveIntent` and `previewDraft`; they are
 * never written back, so a user's own choice survives a policy edit.
 */
export interface IntentDraft {
  readonly profile: Profile;
  readonly requirements: Requirements;
  /** Explicitly selected features only; implied dependencies are derived. */
  readonly features: readonly FeatureId[];
  readonly adapter: AdapterChoice;
  readonly channel: Channel;
  readonly offline: boolean;
  /** The loaded catalog before policy pins are applied. */
  readonly catalog: Catalog;
  readonly policies: readonly TeamPolicy[];
  /** An explicitly supplied frozen snapshot, already validated. */
  readonly snapshot?: VersionSnapshot;
  /** A validated literal template pack. */
  readonly pack?: TemplatePack;
  readonly execution: ExecutionSettings;
  readonly provenance: Provenance;
  /** Increases with every committed edit so stale results can be recognised. */
  readonly inputRevision: number;
}

/**
 * Raw inputs for the first draft. Layers apply in a fixed order:
 * defaults -> preset -> imported intent -> explicit values.
 */
export interface DraftSources {
  catalog: Catalog;
  preset?: string;
  /** Parsed JSON of an imported profile or version 2 intent. */
  imported?: unknown;
  /** Parsed JSON of a requirements overlay, applied over the import. */
  requirements?: unknown;
  /** Explicit profile values, already numeric. */
  profile?: Partial<Profile>;
  /** Explicit requirement values; absent keys keep the lower layers. */
  explicitRequirements?: Partial<Requirements>;
  /** Explicit feature selection; undefined keeps the imported selection. */
  features?: readonly string[];
  policies?: readonly TeamPolicy[];
  adapter?: string;
  channel?: Channel;
  offline?: boolean;
  snapshot?: VersionSnapshot;
  pack?: TemplatePack;
  execution?: Partial<ExecutionSettings>;
  provenance?: Partial<Provenance>;
}

export const MAX_POLICIES = 10;

export function assertPolicyCount(count: number): void {
  if (count > MAX_POLICIES)
    throw new ProjectError(
      "TOO_MANY_POLICIES",
      `At most ${MAX_POLICIES} policy packs may be composed.`,
    );
}

export function validateFeatures(selected: readonly string[]): FeatureId[] {
  if (
    selected.some((f) => !(featureIds as readonly string[]).includes(f)) ||
    new Set(selected).size !== selected.length
  )
    throw new ProjectError(
      "INVALID_FEATURES",
      "Choose unique feature IDs: backend, auth, jobs, uploads (or none).",
    );
  return selected as FeatureId[];
}

export function createDraft(sources: DraftSources): IntentDraft {
  const { catalog } = sources;
  const preset =
    sources.preset === undefined
      ? undefined
      : catalog.presets.find((p) => p.id === sources.preset);
  if (sources.preset !== undefined && !preset)
    throw new ProjectError(
      "UNKNOWN_PRESET",
      `Unknown preset. Choose ${catalog.presets.map((p) => p.id).join(", ")}.`,
    );
  let profile = parseProfile(preset?.profile ?? {}, catalog.defaultProfile);
  const imported =
    sources.imported === undefined
      ? undefined
      : parseIntent(sources.imported, profile);
  if (imported) profile = imported.profile;
  profile = parseProfile(sources.profile ?? {}, profile);
  const features = validateFeatures(
    sources.features ?? imported?.features ?? [],
  );
  const policies = [...(sources.policies ?? [])];
  assertPolicyCount(policies.length);
  const requirements = parseRequirements({
    ...imported?.requirements,
    ...(sources.requirements as object | undefined),
    ...sources.explicitRequirements,
    // The Next adapter implies server rendering unless it was set explicitly.
    ...(sources.adapter === "next" &&
    sources.explicitRequirements?.rendering === undefined
      ? { rendering: "ssr" }
      : {}),
  });
  const adapter = sources.adapter ?? "auto";
  if (adapter !== "auto" && !adapters.some((a) => a.id === adapter))
    adapterFor(adapter, profile.app);
  return {
    profile,
    requirements,
    features,
    adapter: adapter as AdapterChoice,
    channel: sources.channel ?? "verified",
    offline: sources.offline ?? false,
    catalog,
    policies,
    ...(sources.snapshot ? { snapshot: sources.snapshot } : {}),
    ...(sources.pack ? { pack: sources.pack } : {}),
    execution: { ...DEFAULT_EXECUTION, ...sources.execution },
    provenance: {
      ...sources.provenance,
      // Parallel to `policies`; supplied-in-memory policies carry a content digest.
      policies: policies.map(
        (policy, index) =>
          sources.provenance?.policies?.[index] ?? {
            path: "(supplied directly)",
            sha256: digest(canonicalJson(policy)),
            id: policy.id,
          },
      ),
    },
    inputRevision: 0,
  };
}

/** A committed user edit. Only the named requested fields change. */
export interface DraftEdit {
  profile?: Partial<Profile>;
  requirements?: Partial<Requirements>;
  features?: readonly FeatureId[];
  adapter?: AdapterChoice;
  channel?: Channel;
  offline?: boolean;
  execution?: Partial<ExecutionSettings>;
  catalog?: Catalog;
  policies?: readonly TeamPolicy[];
  /** `null` clears a loaded value. */
  snapshot?: VersionSnapshot | null;
  pack?: TemplatePack | null;
  provenance?: Partial<Provenance>;
}

/**
 * Apply an edit as the new requested value. The original flags are never
 * consulted again, so an interactive change always wins over its import.
 * Validation happens in `previewDraft`, which reports stable field errors.
 */
export function editDraft(draft: IntentDraft, edit: DraftEdit): IntentDraft {
  const { snapshot: _s, pack: _p, ...kept } = draft;
  void _s;
  void _p;
  const snapshot = edit.snapshot === undefined ? draft.snapshot : edit.snapshot;
  const pack = edit.pack === undefined ? draft.pack : edit.pack;
  const provenance: Provenance = { ...draft.provenance, ...edit.provenance };
  // A cleared input leaves no stale provenance behind.
  for (const key of [
    "catalog",
    "requirements",
    "pack",
    "snapshot",
    "verificationEnv",
  ] as const)
    if (
      edit.provenance &&
      key in edit.provenance &&
      edit.provenance[key] === undefined
    )
      delete provenance[key];
  return {
    ...kept,
    profile: { ...draft.profile, ...edit.profile },
    requirements: { ...draft.requirements, ...edit.requirements },
    features: edit.features ? [...edit.features] : draft.features,
    adapter: edit.adapter ?? draft.adapter,
    channel: edit.channel ?? draft.channel,
    offline: edit.offline ?? draft.offline,
    catalog: edit.catalog ?? draft.catalog,
    policies: edit.policies ? [...edit.policies] : draft.policies,
    ...(snapshot ? { snapshot } : {}),
    ...(pack ? { pack } : {}),
    execution: { ...draft.execution, ...edit.execution },
    provenance,
    inputRevision: draft.inputRevision + 1,
  };
}

/** Policy-effective values derived from a draft; the draft is not changed. */
export function effectiveIntent(draft: IntentDraft): ReturnType<
  typeof applyPolicies
> & {
  requirements: Requirements;
  features: FeatureId[];
} {
  return {
    ...applyPolicies(draft.profile, draft.catalog, [...draft.policies]),
    requirements: draft.requirements,
    features: [...draft.features],
  };
}

/**
 * Pure policy and requirement analysis shared by recommend, preview and
 * planning. The returned recommendation lists policy reasons before analysis
 * notes. Adapter and channel rules are separate (see `chooseSetup`).
 */
export function analyzeDraft(draft: IntentDraft): {
  effective: ReturnType<typeof effectiveIntent>;
  analysis: ReturnType<typeof analyzeIntent>;
} {
  const effective = effectiveIntent(draft);
  const analysis = analyzeIntent(
    effective.profile,
    effective.catalog,
    effective.requirements,
    effective.features,
  );
  analysis.recommendation.considerations.push(
    ...effective.reasons,
    ...analysis.considerations,
  );
  return { effective, analysis };
}
