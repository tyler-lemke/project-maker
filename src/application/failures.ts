import { ProjectError } from "../domain/errors.js";

/**
 * Run `fn`; return the ProjectError it throws, if any. A ProjectError is a
 * known user-facing incompatibility. Anything else is a programming error and
 * propagates, so it is never mistaken for an excluded choice.
 */
export function knownFailure(fn: () => unknown): ProjectError | undefined {
  try {
    fn();
    return undefined;
  } catch (error) {
    if (error instanceof ProjectError) return error;
    throw error;
  }
}

/** Stable identifiers for the draft fields that control an error. */
export function controllingFields(error: ProjectError): string[] {
  const issues = Array.isArray(error.details)
    ? (error.details as { path?: unknown[] }[])
    : [];
  const named = (prefix: string): string[] =>
    [
      ...new Set(
        issues.flatMap((i) =>
          typeof i.path?.[0] === "string" ? [`${prefix}.${i.path[0]}`] : [],
        ),
      ),
    ].sort();
  switch (error.code) {
    case "INVALID_PROFILE":
      return named("profile").length ? named("profile") : ["profile"];
    case "INVALID_REQUIREMENTS":
      return named("requirements").length
        ? named("requirements")
        : ["requirements"];
    case "INVALID_FEATURES":
    case "DUPLICATE_FEATURE":
      return ["features"];
    case "SSR_APP_CONFLICT":
      return ["requirements.rendering", "profile.app"];
    case "SSR_TOPOLOGY_CONFLICT":
      return ["requirements.rendering", "profile.architecture"];
    case "BACKEND_APP_CONFLICT":
    case "FEATURE_BACKEND_REQUIRED":
    case "NATIVE_AUTH_UNSUPPORTED":
      return ["features", "profile.app"];
    case "FEATURE_TOPOLOGY_UNSUPPORTED":
    case "BACKEND_TOPOLOGY_UNSUPPORTED":
      return ["features", "profile.architecture"];
    case "SYNC_UNSUPPORTED":
      return ["requirements.connectivity", "requirements.sharing"];
    case "OFFLINE_SERVER_UNSUPPORTED":
      return ["requirements.connectivity", "profile.app"];
    case "UNSUPPORTED_ADAPTER":
      return ["adapter", "profile.app"];
    case "POLICY_ADAPTER_DENIED":
      return ["adapter", "policies"];
    case "POLICY_CHANNEL_DENIED":
      return ["channel", "policies"];
    case "SSR_REQUIRED":
    case "REQUIREMENT_ADAPTER_CONFLICT":
      return ["adapter", "requirements.rendering"];
    case "PACK_RECIPE_MISMATCH":
      return ["pack", "profile.app", "profile.architecture"];
    case "POLICY_SNAPSHOT_CONFLICT":
      return ["snapshot", "policies"];
    case "INVALID_POLICY":
    case "DUPLICATE_POLICY":
    case "UNKNOWN_POLICY_PIN":
    case "POLICY_PIN_CONFLICT":
    case "TOO_MANY_POLICIES":
      return ["policies"];
    default:
      return [];
  }
}
