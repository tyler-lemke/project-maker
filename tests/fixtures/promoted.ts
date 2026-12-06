import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planFromDraft } from "../../src/application/planning.js";
import type { IntentDraft } from "../../src/application/intent.js";
import { captureArtifact, storeArtifact } from "../../src/setup/artifacts.js";
import { textSources } from "../../src/setup/compose.js";
import type { SetupEvidence } from "../../src/setup/contracts.js";
import { planScope } from "../../src/setup/planner.js";
import { SETUP_SUITE } from "../../src/setup/registry.js";
import { promoteSnapshot } from "../../src/setup/snapshots.js";

/**
 * Promote a snapshot into a fresh cache through the real promotion path.
 * The stage results are fixture data that exercise scope matching; they are
 * not claims about an execution. Only builtin CLI-style scopes (no creator,
 * HTTP, browser or database stages) are supported here.
 */
export async function promoteFor(
  draft: IntentDraft,
): Promise<{ cache: string; evidence: SetupEvidence }> {
  const cache = await mkdtemp(join(tmpdir(), "pm-promoted-"));
  const { plan } = await planFromDraft(draft, { cache });
  const files = textSources({ "package-lock.json": "{}" });
  const artifact = captureArtifact(plan, files);
  await storeArtifact(artifact, files, cache);
  const evidence: SetupEvidence = {
    schemaVersion: 1,
    kind: "setup-evidence",
    planId: plan.id,
    snapshotId: plan.snapshot.id,
    artifactId: artifact.id,
    lockDigest: artifact.lockDigest!,
    runtime: plan.runtime,
    suite: SETUP_SUITE,
    checkedAt: "2026-10-05T00:00:00.000Z",
    scope: planScope(plan),
    results: [
      "source",
      "install",
      "compatibility",
      "checks",
      "build",
      "replay",
      "package",
    ].map((stage) => ({
      stage: stage as "source",
      status: "passed" as const,
      detail: "Fixture stage for scope-matching tests",
      durationMs: 0,
      exitCode: 0,
    })),
  };
  await promoteSnapshot(plan.snapshot, evidence, cache);
  return { cache, evidence };
}
