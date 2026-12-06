import { render } from "ink";
import { createDraft, type IntentDraft } from "../application/intent.js";
import type { ExecutionResultData } from "../application/results.js";
import type { ResolvedReview } from "../application/review.js";
import type { Catalog } from "../domain/catalog.js";
import { messageOf, ProjectError } from "../domain/errors.js";
import type { Profile } from "../domain/profile.js";
import type { Recommendation } from "../domain/recommend.js";
import { WorkbenchApp, type WorkbenchAppProps } from "./app.js";
import {
  defaultPreviewFor,
  type Dependencies,
  type Outcome,
  type UiPreview,
} from "./state.js";

export { WorkbenchApp } from "./app.js";
export type { WorkbenchAppProps } from "./app.js";

/**
 * Compatibility surface for callers of the original profile-only workbench.
 * It edits the same requested profile through the reducer-driven shell and
 * reports the chosen profile, or null on cancel.
 */
export function Workbench({
  initial,
  catalog,
  onDone,
  setupSummary,
  recommendationFor,
  screenReader,
}: {
  initial: Profile;
  catalog: Catalog;
  onDone: (profile: Profile | null) => void;
  setupSummary?: string[];
  recommendationFor?: (profile: Profile) => Recommendation;
  screenReader?: boolean;
}) {
  // The draft is created once; later edits live in the shell's state.
  const draft = createDraft({ catalog, profile: initial });
  const previewFor: Dependencies["previewFor"] = recommendationFor
    ? (candidate, previous): UiPreview => {
        try {
          return {
            status: "valid",
            revision: candidate.inputRevision,
            recommendation: recommendationFor(candidate.profile),
          };
        } catch (error) {
          const stale =
            previous?.status === "valid"
              ? previous.recommendation
              : previous?.stale;
          return {
            status: "invalid",
            revision: candidate.inputRevision,
            code: error instanceof ProjectError ? error.code : "INVALID_INPUT",
            message: messageOf(error),
            fields: [],
            ...(stale ? { stale } : {}),
          };
        }
      }
    : defaultPreviewFor;
  return (
    <WorkbenchApp
      draft={draft}
      previewFor={previewFor}
      setupSummary={setupSummary}
      screenReader={screenReader}
      onDone={(outcome: Outcome) =>
        onDone(outcome.kind === "submit" ? outcome.draft.profile : null)
      }
    />
  );
}

export async function openWorkbench(
  initial: Profile,
  catalog: Catalog,
  setupSummary?: string[],
  recommendationFor?: (profile: Profile) => Recommendation,
  options: { screenReader?: boolean } = {},
): Promise<Profile | null> {
  let selection: Profile | null = null;
  const instance = render(
    <Workbench
      initial={initial}
      catalog={catalog}
      setupSummary={setupSummary}
      recommendationFor={recommendationFor}
      screenReader={options.screenReader}
      onDone={(profile) => {
        selection = profile;
      }}
    />,
    {
      exitOnCtrlC: false,
      ...(options.screenReader ? { isScreenReaderEnabled: true } : {}),
    },
  );
  try {
    await instance.waitUntilExit();
  } finally {
    // Always release the owned Ink instance, including after an error.
    instance.unmount();
    instance.cleanup();
  }
  return selection;
}

/**
 * Open the workbench on a complete draft and return the complete edited
 * draft (profile, requirements, features, policies, setup settings and loaded
 * inputs), or null if the user cancelled.
 */
export async function openWorkbenchDraft(
  draft: IntentDraft,
  options: {
    setupSummary?: string[];
    screenReader?: boolean;
    loadInput?: WorkbenchAppProps["loadInput"];
    resolver?: WorkbenchAppProps["resolver"];
    executor?: WorkbenchAppProps["executor"];
    savePlan?: WorkbenchAppProps["savePlan"];
    readEvidence?: WorkbenchAppProps["readEvidence"];
  } = {},
): Promise<{
  draft: IntentDraft;
  resolved?: ResolvedReview;
  /** Present when the run happened inside the interface. */
  executed?: {
    status: "success" | "failed" | "cancelled";
    result: ExecutionResultData;
  };
} | null> {
  let result: {
    draft: IntentDraft;
    resolved?: ResolvedReview;
    executed?: {
      status: "success" | "failed" | "cancelled";
      result: ExecutionResultData;
    };
  } | null = null;
  const instance = render(
    <WorkbenchApp
      draft={draft}
      setupSummary={options.setupSummary}
      screenReader={options.screenReader}
      loadInput={options.loadInput}
      resolver={options.resolver}
      executor={options.executor}
      savePlan={options.savePlan}
      readEvidence={options.readEvidence}
      onDone={(outcome) => {
        result =
          outcome.kind === "submit"
            ? {
                draft: outcome.draft,
                ...(outcome.resolved ? { resolved: outcome.resolved } : {}),
              }
            : outcome.kind === "executed"
              ? {
                  draft: outcome.draft,
                  executed: { status: outcome.status, result: outcome.result },
                }
              : null;
      }}
    />,
    {
      exitOnCtrlC: false,
      ...(options.screenReader ? { isScreenReaderEnabled: true } : {}),
    },
  );
  try {
    await instance.waitUntilExit();
  } finally {
    instance.unmount();
    instance.cleanup();
  }
  return result;
}
