import { join } from "node:path";
import type { Catalog } from "../domain/catalog.js";
import { ProjectError } from "../domain/errors.js";
import { canonicalJson, digest } from "../domain/json.js";
import {
  cacheDirectory,
  ensureCache,
  readRecord,
  writeRecord,
} from "./cache.js";
import { loadArtifact } from "./artifacts.js";
import {
  evidenceSchema,
  parseSnapshot,
  type Runtime,
  type SetupEvidence,
  type VersionSnapshot,
} from "./contracts.js";
import { SETUP_SUITE } from "./registry.js";
import { currentRuntime } from "./runner.js";
import { planScope } from "./planner.js";

const policyId = (catalog: Catalog): string => {
  const policy: Record<string, unknown> = { ...catalog };
  delete policy.versions;
  return digest(canonicalJson(policy));
};
export async function saveSnapshot(
  snapshot: VersionSnapshot,
  cache?: string,
): Promise<string> {
  const parsed = parseSnapshot(snapshot);
  const path = join(await ensureCache(cache), `snapshot-${parsed.id}.json`);
  const previous = await readRecord(path, 8 * 1024 * 1024);
  if (!previous) await writeRecord(path, parsed);
  else if (parseSnapshot(previous).id !== parsed.id)
    throw new ProjectError("SNAPSHOT_MISMATCH", "Cached snapshot has changed.");
  return path;
}
export async function verifiedSnapshot(
  catalog: Catalog,
  cache?: string,
  /** Operation-scoped runtime identity; read fresh when omitted. */
  current?: Runtime,
): Promise<VersionSnapshot | undefined> {
  const pointer = (await readRecord(
    join(cacheDirectory(cache), `verified-${policyId(catalog)}.json`),
  )) as { snapshot?: unknown; scope?: unknown } | undefined;
  if (!pointer) return undefined;
  const snapshot = parseSnapshot(pointer.snapshot);
  const evidence = snapshot.evidence!;
  const runtime = current ?? (await currentRuntime());
  // Keep the old record, but require this runtime to match before using it as a default.
  if (
    evidence.suite !== SETUP_SUITE ||
    canonicalJson(evidence.runtime) !== canonicalJson(runtime) ||
    policyId(snapshot.catalog) !== policyId(catalog)
  )
    return undefined;
  return snapshot;
}
/**
 * Read the recorded verified snapshot for a catalog policy without applying
 * the runtime/suite checks, so callers can say why evidence does not apply and
 * tell a missing or damaged record apart from a real observed failure.
 */
export async function inspectVerified(
  catalog: Catalog,
  cache?: string,
): Promise<
  | { status: "none" }
  | { status: "unreadable"; reason: string }
  | { status: "present"; snapshot: VersionSnapshot; catalogMatches: boolean }
> {
  let pointer: { snapshot?: unknown } | undefined;
  try {
    pointer = (await readRecord(
      join(cacheDirectory(cache), `verified-${policyId(catalog)}.json`),
    )) as typeof pointer;
  } catch (error) {
    return {
      status: "unreadable",
      reason: error instanceof Error ? error.message : String(error),
    };
  }
  if (!pointer) return { status: "none" };
  try {
    const snapshot = parseSnapshot(pointer.snapshot);
    return {
      status: "present",
      snapshot,
      catalogMatches: policyId(snapshot.catalog) === policyId(catalog),
    };
  } catch (error) {
    return {
      status: "unreadable",
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}
export async function promoteSnapshot(
  snapshot: VersionSnapshot,
  input: unknown,
  cache?: string,
): Promise<VersionSnapshot> {
  const evidence = evidenceSchema.parse(input);
  const { artifact } = await loadArtifact(evidence.artifactId, cache);
  const expectedScope = planScope(artifact.plan);
  if (
    canonicalJson(evidence.scope) !== canonicalJson(expectedScope) ||
    evidence.suite !== SETUP_SUITE ||
    evidence.planId !== artifact.plan.id ||
    evidence.snapshotId !== snapshot.id ||
    artifact.plan.snapshot.id !== snapshot.id ||
    evidence.lockDigest !== artifact.lockDigest ||
    canonicalJson(evidence.runtime) !== canonicalJson(await currentRuntime())
  )
    throw new ProjectError(
      "EVIDENCE_MISMATCH",
      "Promotion needs current evidence for this exact plan, snapshot, artifact, lock, suite and runtime.",
    );
  const promoted = parseSnapshot({
    ...snapshot,
    verification: "verified",
    evidence,
  });
  const root = await ensureCache(cache);
  // The pointer is the only mutable promotion record. Failed checks never reach this write.
  await writeRecord(join(root, `verified-${policyId(snapshot.catalog)}.json`), {
    schemaVersion: 1,
    kind: "verified-snapshot",
    snapshot: promoted,
    scope: evidence.scope,
  });
  return promoted;
}
export function evidenceStatus(evidence?: SetupEvidence): string {
  return evidence
    ? `${evidence.scope?.recipe ?? "unknown recipe"} · tested ${evidence.checkedAt} · ${evidence.results.filter((r) => r.status === "passed").length} passed checks`
    : "unverified metadata/source candidate";
}
