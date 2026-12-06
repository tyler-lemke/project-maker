import { ProjectError } from "../domain/errors.js";
import { canonicalJson } from "../domain/json.js";
import { analyzeIntent } from "../domain/intent.js";
import type { Catalog } from "../domain/catalog.js";
import type {
  AdapterId,
  SetupPlan,
  VersionSnapshot,
} from "../setup/contracts.js";
import { planScope, setupPlan } from "../setup/planner.js";
import { defaultAdapter } from "../setup/registry.js";
import { resolveSnapshot, type ResolveOptions } from "../setup/resolver.js";
import { runtimeIdentity } from "../setup/runner.js";
import { verifiedSnapshot } from "../setup/snapshots.js";
import { effectiveIntent, type IntentDraft } from "./intent.js";
import { chooseSetup } from "./setup-choice.js";

/** Effects and observers for one planning operation. None is part of plan identity. */
export interface PlanSettings {
  cache?: string;
  /** Bypass the metadata cache TTL on the fresh channel; never promotes anything. */
  refresh?: boolean;
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
  now?: Date;
  transport?: ResolveOptions["transport"];
  sdkTransport?: ResolveOptions["sdkTransport"];
}
export interface PlanResult {
  plan: SetupPlan;
  /** Where the plan's version snapshot came from. */
  snapshot: "explicit" | "resolved" | "verified" | "bundled";
  /**
   * A verified snapshot only applies to the exact scope it was promoted for.
   * `marked-unverified` keeps it but labels it so; `bundled-pins` drops it.
   */
  scopeFallback: "none" | "marked-unverified" | "bundled-pins";
}

const cancelled = (): ProjectError =>
  new ProjectError("CANCELLED", "Planning cancelled.", 130);

/**
 * Freeze a plan from a draft. This is the only place that may read metadata,
 * the cache or the npm runtime on behalf of a draft, and it does so only when
 * called. It settles only after every resolver worker and cache write has
 * finished, so a caller may start a replacement operation once it returns or
 * rejects.
 */
export async function planFromDraft(
  draft: IntentDraft,
  settings: PlanSettings = {},
): Promise<PlanResult> {
  const effective = effectiveIntent(draft);
  const analysis = analyzeIntent(
    effective.profile,
    effective.catalog,
    effective.requirements,
    effective.features,
  );
  const requested = chooseSetup(draft, analysis).adapter;
  // Every operation validates its own npm/runtime identity; nothing is shared
  // through process-global state.
  const { runtime } = await runtimeIdentity();
  if (settings.signal?.aborted) throw cancelled();
  let origin: PlanResult["snapshot"] = "bundled";
  let snapshot: VersionSnapshot | undefined;
  if (draft.snapshot) {
    snapshot = draft.snapshot;
    origin = "explicit";
  } else if (draft.channel === "fresh") {
    snapshot = await resolveSnapshot(effective.catalog, {
      ...(settings.cache ? { cache: settings.cache } : {}),
      offline: draft.offline,
      ...(settings.refresh ? { refresh: true } : {}),
      adapters: [requested],
      features: analysis.features,
      pins: effective.pins,
      ...(settings.signal ? { signal: settings.signal } : {}),
      ...(settings.now ? { now: settings.now } : {}),
      ...(settings.transport ? { transport: settings.transport } : {}),
      ...(settings.sdkTransport ? { sdkTransport: settings.sdkTransport } : {}),
      ...(settings.onProgress ? { onProgress: settings.onProgress } : {}),
    });
    origin = "resolved";
  } else {
    snapshot = await verifiedSnapshot(
      effective.catalog,
      settings.cache,
      runtime,
    );
    if (snapshot) origin = "verified";
  }
  if (settings.signal?.aborted) throw cancelled();
  const scope = snapshot?.evidence?.scope;
  for (const [key, version] of Object.entries(effective.pins))
    if (
      snapshot &&
      snapshot.catalog.versions[key as keyof Catalog["versions"]] !== version
    )
      throw new ProjectError(
        "POLICY_SNAPSHOT_CONFLICT",
        `Frozen snapshot does not retain policy pin ${key}@${version}.`,
      );
  let adapter: AdapterId =
    draft.adapter !== "auto"
      ? draft.adapter
      : (analysis.adapter ??
        (draft.channel === "fresh"
          ? defaultAdapter(draft.profile.app)
          : (scope?.adapter ?? "builtin")));
  const build = () =>
    setupPlan(effective.profile, effective.catalog, {
      adapter,
      ...(snapshot ? { snapshot } : {}),
      requirements: effective.requirements,
      features: analysis.features,
      policies: [...draft.policies],
      ...(draft.pack ? { pack: draft.pack } : {}),
      ...(settings.now ? { now: settings.now } : {}),
      runtime,
    });
  let plan = await build();
  let scopeFallback: PlanResult["scopeFallback"] = "none";
  if (
    snapshot?.verification === "verified" &&
    canonicalJson(scope) !== canonicalJson(planScope(plan))
  ) {
    snapshot = { ...snapshot, verification: "unverified" };
    scopeFallback = "marked-unverified";
    if (
      draft.adapter === "auto" &&
      !analysis.adapter &&
      draft.channel === "verified" &&
      !draft.snapshot
    ) {
      adapter = "builtin";
      snapshot = undefined;
      origin = "bundled";
      scopeFallback = "bundled-pins";
    }
    plan = await build();
  }
  return { plan, snapshot: origin, scopeFallback };
}
