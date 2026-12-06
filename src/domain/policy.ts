import { z } from "zod";
import { parseCatalog, type Catalog } from "./catalog.js";
import { ProjectError } from "./errors.js";
import { canonicalJson, digest } from "./json.js";
import { parseProfile, type Profile } from "./profile.js";
export const policySchema = z.strictObject({
  schemaVersion: z.literal(1),
  id: z.string().regex(/^[a-z][a-z0-9-]{0,62}$/),
  allowedAdapters: z
    .array(z.enum(["builtin", "vite", "expo", "next"]))
    .min(1)
    .max(4)
    .optional(),
  allowedChannels: z
    .array(z.enum(["verified", "fresh"]))
    .min(1)
    .max(2)
    .optional(),
  minimumQuality: z.number().min(0).max(100).optional(),
  preferredArchitecture: z.enum(["thin", "modular"]).optional(),
  versions: z
    .record(z.string(), z.string().regex(/^\d+\.\d+\.\d+$/))
    .optional(),
});
export type TeamPolicy = z.infer<typeof policySchema>;
/** A structured record of one requested value a policy changed. */
export interface PolicyAdjustment {
  policy: string;
  field: "quality" | "architecture";
  requested: number | string;
  effective: number | string;
  reason: string;
}
export function parsePolicy(input: unknown): TeamPolicy {
  const result = policySchema.safeParse(input);
  if (!result.success)
    throw new ProjectError(
      "INVALID_POLICY",
      "Invalid declarative team policy.",
      2,
      result.error.issues,
    );
  return result.data;
}
export function applyPolicies(
  profile: Profile,
  catalog: Catalog,
  policies: TeamPolicy[],
): {
  profile: Profile;
  catalog: Catalog;
  reasons: string[];
  digest: string;
  pins: Record<string, string>;
  adjustments: PolicyAdjustment[];
} {
  const normalized = { ...profile };
  const revised = structuredClone(catalog);
  const reasons: string[] = [];
  const pins: Record<string, string> = {};
  const adjustments: PolicyAdjustment[] = [];
  if (new Set(policies.map((p) => p.id)).size !== policies.length)
    throw new ProjectError("DUPLICATE_POLICY", "Policy IDs must be unique.");
  for (const policy of policies) {
    if (
      policy.minimumQuality !== undefined &&
      normalized.quality < policy.minimumQuality
    ) {
      const reason = `${policy.id} requires quality ${policy.minimumQuality} or higher.`;
      adjustments.push({
        policy: policy.id,
        field: "quality",
        requested: normalized.quality,
        effective: policy.minimumQuality,
        reason,
      });
      normalized.quality = policy.minimumQuality;
      reasons.push(reason);
    }
    if (
      policy.preferredArchitecture &&
      normalized.architecture === "auto" &&
      ["web", "api"].includes(normalized.app)
    ) {
      const reason = `${policy.id} prefers ${policy.preferredArchitecture} for server applications.`;
      adjustments.push({
        policy: policy.id,
        field: "architecture",
        requested: normalized.architecture,
        effective: policy.preferredArchitecture,
        reason,
      });
      normalized.architecture = policy.preferredArchitecture;
      reasons.push(reason);
    }
    for (const [name, version] of Object.entries(policy.versions ?? {})) {
      if (!(name in revised.versions))
        throw new ProjectError(
          "UNKNOWN_POLICY_PIN",
          `Policy cannot pin unsupported package key ${name}.`,
        );
      if (pins[name] && pins[name] !== version)
        throw new ProjectError(
          "POLICY_PIN_CONFLICT",
          `Policies disagree on ${name}.`,
        );
      pins[name] = version;
      revised.versions[name as keyof Catalog["versions"]] = version;
    }
  }
  return {
    profile: parseProfile(normalized),
    catalog: parseCatalog(revised),
    reasons,
    digest: digest(canonicalJson(policies)),
    pins,
    adjustments,
  };
}
export function enforceAdapter(adapter: string, policies: TeamPolicy[]): void {
  for (const policy of policies)
    if (
      policy.allowedAdapters &&
      !policy.allowedAdapters.includes(adapter as "builtin")
    )
      throw new ProjectError(
        "POLICY_ADAPTER_DENIED",
        `${policy.id} does not allow setup adapter ${adapter}.`,
      );
}

export function enforceChannel(channel: string, policies: TeamPolicy[]): void {
  for (const policy of policies)
    if (
      policy.allowedChannels &&
      !policy.allowedChannels.includes(channel as "verified")
    )
      throw new ProjectError(
        "POLICY_CHANNEL_DENIED",
        `${policy.id} does not allow the ${channel} channel.`,
      );
}
