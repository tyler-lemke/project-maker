import { verificationOutlook } from "../application/evidence.js";
import { describeEvidence } from "../application/evidence.js";
import { setupDisclosure } from "../application/guidance.js";
import { resolveRemedy } from "../application/review.js";
import { planRecommendation } from "../setup/planner.js";
import { compose } from "../setup/compose.js";
import type { UiState } from "./state.js";

const short = (id: string) => id.slice(0, 12);
/**
 * Text for the review screen in every resolution state. Everything about a
 * resolved plan comes from the frozen plan and review records, never from the
 * mutable draft, so the screen cannot show one project and apply another.
 */
export function reviewLines(state: UiState): {
  about: string[];
  status: string[];
} {
  const op = state.operation;
  if (op.kind === "resolving")
    return {
      about: [
        "Resolving. Only package metadata and cache are read; no creator runs, nothing is installed and no files are created.",
        ...state.resolveProgress,
      ],
      status: ["Esc cancels and keeps your choices."],
    };
  if (op.kind === "resolve-failed") {
    const remedy = resolveRemedy(op.code);
    return {
      about: [op.message, ...(remedy ? [`Try: ${remedy}`] : [])],
      status: [
        `✗ ${op.code}: your choices are kept. Back to edit, or resolve again.`,
      ],
    };
  }
  const resolved = state.resolved;
  if (op.kind !== "resolved-review" || !resolved)
    return { about: ["Not resolved yet."], status: [] };
  const { plan, review } = resolved;
  const snapshot = plan.snapshot;
  const creator = snapshot.creators.find((c) => c.adapter === plan.adapter);
  const rec = planRecommendation(plan);
  const disclosure = setupDisclosure(
    {
      ...state.draft,
      // The reviewed choices, not whatever the draft says now.
      execution: {
        ...state.draft.execution,
        install: review.install,
        verify: review.verify,
      },
      channel: state.draft.channel,
      offline: review.offline,
    },
    plan.adapter,
  );
  const outlook = verificationOutlook(state.draft).filter(
    (o) => o.status === "unavailable",
  );
  // Most decision-relevant first: identity, target, what executes, evidence,
  // what is known about the files, then supporting detail.
  const about: string[] = [
    `Plan ${short(plan.id)} · review ${short(review.id)} · ${plan.recipe} on ${plan.adapter}`,
    `Creates ${review.target.parent}/${review.target.name}`,
    creator
      ? `Creator: ${creator.package}@${creator.version}${creator.template ? ` with ${creator.template}` : ""} (exact, integrity-pinned). Downloaded and executed before any source exists.`
      : "No creator: the built-in source renderer runs offline.",
    `Versions: ${snapshot.source} ${snapshot.verification}, discovered ${snapshot.checkedAt.slice(0, 10)}. ${describeEvidence(snapshot, plan.recipe).label}.`,
    ...(resolved.resolution.scopeFallback !== "none"
      ? [
          resolved.resolution.scopeFallback === "bundled-pins"
            ? "A verified snapshot did not match this exact scope, so bundled pins are used."
            : "The chosen snapshot did not match its verified scope; it is shown as unverified.",
        ]
      : []),
    plan.adapter === "builtin"
      ? `File inventory: ${compose(plan).files.size} files, known now.`
      : "File inventory: prospective; captured after the creator runs.",
    `Application install: ${review.install ? "yes, with npm" : "no"}${review.verify ? "; verify runs checks and probes" : ""}. ${disclosure.metadata}`,
    ...(outlook.length
      ? [`Not verified here: ${outlook.map((o) => o.stage).join(", ")}.`]
      : []),
    review.verificationEnv
      ? `Verification env: sha256 ${short(review.verificationEnv.sha256)} (${review.verificationEnv.size} bytes). Values are never shown or stored.`
      : "Verification env: none.",
    `Runtime: node ${review.runtime.node}, npm ${review.runtime.npm} (${review.runtime.platform}/${review.runtime.arch}).`,
    `Stack: ${rec.stack.join(" + ")} · ${rec.topology} · ${rec.storage} · ${rec.qualityTier}`,
    `Features: ${plan.features?.join(", ") || "none"}${plan.policies?.length ? ` · policies: ${plan.policies.map((p) => p.id).join(" → ")}` : ""}`,
  ];
  const status = [
    `✓ frozen plan ${short(plan.id)}; Create applies exactly this.`,
  ];
  if (state.save.state === "saved")
    status.push(`Saved plan to ${state.save.message}.`);
  if (state.save.state === "saving") status.push("Saving…");
  if (state.save.state === "error")
    status.push(`Not saved: ${state.save.message}`);
  return { about, status };
}
