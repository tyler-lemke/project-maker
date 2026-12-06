import { mkdtemp, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { captureArtifact, storeArtifact } from "../src/setup/artifacts.js";
import { pruneCache } from "../src/setup/cache-manager.js";
import { textSources } from "../src/setup/compose.js";
import { promoteSnapshot } from "../src/setup/snapshots.js";
import { planScope } from "../src/setup/planner.js";
import { SETUP_SUITE } from "../src/setup/registry.js";
import { type SetupEvidence } from "../src/setup/contracts.js";
import { fixturePlan } from "./setup-fixture.js";
it("rejects incomplete or wrong-tuple promotion and keeps the previous cache intact", async () => {
  const root = await mkdtemp(join(tmpdir(), "pm-promotion-"));
  const plan = await fixturePlan();
  const files = textSources({ "package-lock.json": "{}" });
  const artifact = captureArtifact(plan, files);
  await storeArtifact(artifact, files, root);
  const evidence: SetupEvidence = {
    schemaVersion: 1,
    kind: "setup-evidence",
    planId: plan.id,
    snapshotId: plan.snapshot.id,
    artifactId: artifact.id,
    lockDigest: artifact.lockDigest!,
    runtime: plan.runtime,
    suite: SETUP_SUITE,
    checkedAt: new Date().toISOString(),
    scope: planScope(plan),
    results: [
      {
        stage: "source",
        status: "passed",
        detail: "Fixture",
        durationMs: 0,
        exitCode: 0,
      },
    ],
  };
  await expect(promoteSnapshot(plan.snapshot, evidence, root)).rejects.toThrow(
    /required checks/,
  );
  await expect(
    promoteSnapshot(
      plan.snapshot,
      { ...evidence, planId: "f".repeat(64) },
      root,
    ),
  ).rejects.toThrow(/exact plan/);
});
it("prunes only recorded unreferenced blobs and preserves foreign files", async () => {
  const root = await mkdtemp(join(tmpdir(), "pm-prune-"));
  const plan = await fixturePlan();
  const files = textSources({ "owned.txt": "owned content" });
  const artifact = captureArtifact(plan, files);
  await storeArtifact(artifact, files, root);
  await unlink(join(root, `artifact-${artifact.id}.json`));
  const foreign = join(root, "blobs", "a".repeat(64));
  await writeFile(foreign, "keep");
  const pruned = await pruneCache(root, 0);
  expect(pruned.removed).toHaveLength(1);
  expect(await readFile(foreign, "utf8")).toBe("keep");
});
