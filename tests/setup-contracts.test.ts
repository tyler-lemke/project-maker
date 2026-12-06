import { describe, expect, it } from "vitest";
import { loadCatalog } from "../src/domain/catalog.js";
import { DEFAULT_PROFILE } from "../src/domain/profile.js";
import {
  artifactDigest,
  parseArtifact,
  parsePlan,
  parseSnapshot,
  planDigest,
  snapshotDigest,
  type SetupPlan,
  type VersionSnapshot,
} from "../src/setup/contracts.js";
import { adapterFor } from "../src/setup/registry.js";

async function fixture(): Promise<SetupPlan> {
  const snapshot: VersionSnapshot = {
    schemaVersion: 1,
    kind: "version-snapshot",
    id: "0".repeat(64),
    checkedAt: "2026-10-04T00:00:00.000Z",
    source: "bundled",
    catalog: await loadCatalog(),
    creators: [],
    packages: [],
    verification: "unverified",
  };
  snapshot.id = snapshotDigest(snapshot);
  const plan: SetupPlan = {
    schemaVersion: 2,
    kind: "setup-plan",
    id: "0".repeat(64),
    createdAt: "2026-10-04T00:00:00.000Z",
    generatorVersion: "0.1.0",
    state: "resolved",
    profile: { ...DEFAULT_PROFILE },
    snapshot,
    adapter: "builtin",
    recipe: "web-thin",
    runtime: {
      node: "24.10.0",
      npm: "11.6.0",
      platform: "darwin",
      arch: "arm64",
    },
    layers: [{ id: "builtin", version: "1.0.0" }],
    sideEffects: ["Source publication"],
    preview: "prospective",
  };
  plan.id = planDigest(plan);
  return plan;
}
describe("frozen setup contracts", () => {
  it("loads a v1 catalog/profile in a v2 setup plan without changing them", async () => {
    const plan = await fixture();
    expect(parsePlan(plan)).toEqual(plan);
    expect(plan.profile).toEqual(DEFAULT_PROFILE);
    expect(
      parsePlan({ ...plan, createdAt: "2026-10-05T00:00:00.000Z" }).id,
    ).toBe(plan.id);
  });
  it("rejects a changed input, unsupported schema or creator/package mismatch", async () => {
    const plan = await fixture();
    expect(() =>
      parsePlan({ ...plan, profile: { ...plan.profile, quality: 1 } }),
    ).toThrow(/digest/);
    expect(() => parsePlan({ ...plan, schemaVersion: 99 })).toThrow(/Invalid/);
    const adapter = adapterFor("vite");
    plan.adapter = "vite";
    const creator = adapter.creator!;
    plan.snapshot.creators = [
      {
        adapter: "vite",
        package: creator.package,
        version: creator.version!,
        template: creator.template,
        entrypoint: creator.entrypoint,
        integrity: creator.integrity!,
        engines: {},
      },
    ];
    plan.snapshot.creators[0]!.package = "create-expo-app";
    plan.snapshot.id = snapshotDigest(plan.snapshot);
    plan.id = planDigest(plan);
    expect(() => parsePlan(plan)).toThrow(/identity/);
    expect(() => adapterFor("vite", "mobile")).toThrow(/support/);
    expect(() => adapterFor("remote-shell")).toThrow(/support/);
  });
  it("never accepts an unsupported verified claim or silent installed state", async () => {
    const plan = await fixture();
    expect(() =>
      parseSnapshot({ ...plan.snapshot, verification: "verified" }),
    ).toThrow(/evidence/);
    expect(() => parsePlan({ ...plan, state: "install-complete" })).toThrow(
      /Invalid/,
    );
  });
  it("validates source artifacts independently from installation", async () => {
    const artifact = {
      schemaVersion: 1 as const,
      kind: "source-artifact" as const,
      id: "0".repeat(64),
      plan: await fixture(),
      files: [
        {
          path: "logo.png",
          bytes: 12,
          sha256: "a".repeat(64),
          executable: false,
        },
      ],
    };
    artifact.id = artifactDigest(artifact);
    expect(parseArtifact(artifact).lockDigest).toBeUndefined();
    expect(() =>
      parseArtifact({
        ...artifact,
        files: [{ ...artifact.files[0], path: "../outside" }],
      }),
    ).toThrow(/path/);
    expect(() =>
      parseArtifact({
        ...artifact,
        files: [{ ...artifact.files[0], bytes: 17 * 1024 * 1024 }],
      }),
    ).toThrow(/Invalid/);
    expect(() => parseArtifact({ ...artifact, id: "f".repeat(64) })).toThrow(
      /digest/,
    );
  });
});
