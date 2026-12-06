import { knownFailure } from "./failures.js";
import type { Channel, IntentDraft } from "./intent.js";
import type { analyzeIntent } from "../domain/intent.js";
import { enforceAdapter, enforceChannel } from "../domain/policy.js";
import type { AdapterId } from "../setup/contracts.js";
import { adapterFor, defaultAdapter } from "../setup/registry.js";

export interface SetupChoice {
  adapter: AdapterId;
  /** Why this adapter: the user said so, a requirement needs it, or the channel default. */
  basis: "explicit" | "requirement" | "channel-default";
}

/**
 * The adapter and channel rules shared by preview and planning. It reads only
 * code registries and declarative policies, so it is pure. Errors keep their
 * existing codes and arrive in the order planning has always reported them:
 * channel policy, then adapter support, then adapter policy.
 */
export function chooseSetup(
  draft: IntentDraft,
  analysis: Pick<ReturnType<typeof analyzeIntent>, "adapter">,
): SetupChoice {
  enforceChannel(draft.channel, [...draft.policies]);
  const choice: SetupChoice =
    draft.adapter !== "auto"
      ? { adapter: draft.adapter, basis: "explicit" }
      : analysis.adapter
        ? { adapter: analysis.adapter, basis: "requirement" }
        : {
            adapter:
              draft.channel === "fresh"
                ? defaultAdapter(draft.profile.app)
                : "builtin",
            basis: "channel-default",
          };
  checkAdapter(draft, choice.adapter);
  return choice;
}

/** Adapter support for the app, then team policy; independent of the channel. */
export function checkAdapter(
  draft: Pick<IntentDraft, "profile" | "policies">,
  adapter: AdapterId,
): void {
  adapterFor(adapter, draft.profile.app);
  enforceAdapter(adapter, [...draft.policies]);
}

export function channelFailure(
  channel: Channel,
  draft: Pick<IntentDraft, "policies">,
): string | undefined {
  return knownFailure(() => enforceChannel(channel, [...draft.policies]))
    ?.message;
}
