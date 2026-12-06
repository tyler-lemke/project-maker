import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { editDraft } from "../src/application/intent.js";
import { planFromDraft } from "../src/application/planning.js";
import { draftFromOptions } from "../src/cli/intent-options.js";
import { captureArtifact, storeArtifact } from "../src/setup/artifacts.js";
import { textSources } from "../src/setup/compose.js";
import type { SetupEvidence } from "../src/setup/contracts.js";
import { planScope } from "../src/setup/planner.js";
import { SETUP_SUITE } from "../src/setup/registry.js";
import { bundledSnapshot, resolveSnapshot } from "../src/setup/resolver.js";
import { npmIdentity } from "../src/setup/runner.js";
import { promoteSnapshot } from "../src/setup/snapshots.js";
import {
  catalog,
  draftOf,
  scratch,
  teamPolicy,
} from "./application-fixture.js";
import { registryFixture } from "./setup-fixture.js";

const freshCache = () => mkdtemp(join(tmpdir(), "pm-plan-cache-"));

describe("planFromDraft", () => {
  it("carries edited requirements, features and quality into the frozen plan", async () => {
    const cache = await freshCache();
    const draft = draftOf({
      profile: { app: "static", quality: 30 },
      explicitRequirements: { sharing: "shared", workload: "read-heavy" },
      features: ["jobs"],
    });
    const edited = editDraft(draft, {
      profile: { quality: 80 },
      requirements: { workload: "batch" },
    });
    const { plan } = await planFromDraft(edited, { cache });
    expect(plan.profile.quality).toBe(80);
    expect(plan.requirements).toMatchObject({
      sharing: "shared",
      workload: "batch",
    });
    // jobs was explicit; backend is implied by shared data on a client app.
    expect(plan.features).toEqual(["backend", "jobs"]);
    expect(plan.layers.map((l) => l.id)).toEqual(
      expect.arrayContaining(["feature:backend", "feature:jobs"]),
    );
    // The earlier draft, and the explicit selection, were not rewritten.
    expect(draft.features).toEqual(["jobs"]);
    expect(draft.profile.quality).toBe(30);
  });
  it("applies policy floors to the plan without erasing the requested quality", async () => {
    const draft = draftOf({
      profile: { app: "cli", quality: 30 },
      policies: [teamPolicy({ minimumQuality: 90 })],
    });
    const { plan } = await planFromDraft(draft, { cache: await freshCache() });
    expect(plan.profile.quality).toBe(90);
    expect(plan.policies?.[0]?.id).toBe("team");
    expect(draft.profile.quality).toBe(30);
  });
  it("freezes policy pins into bundled versions and rejects an explicit snapshot that lacks them", async () => {
    const policies = [teamPolicy({ versions: { typescript: "5.9.4" } })];
    const cache = await freshCache();
    const { plan } = await planFromDraft(
      draftOf({ profile: { app: "cli" }, policies }),
      { cache },
    );
    expect(plan.snapshot.catalog.versions.typescript).toBe("5.9.4");
    await expect(
      planFromDraft(
        draftOf({
          profile: { app: "cli" },
          policies,
          snapshot: bundledSnapshot(catalog),
        }),
        { cache },
      ),
    ).rejects.toMatchObject({ code: "POLICY_SNAPSHOT_CONFLICT" });
  });
  it("keeps a literal pack conflict an error and accepts a matching pack", async () => {
    const cache = await freshCache();
    const pack = (recipe: string) =>
      ({
        schemaVersion: 1,
        recipe,
        files: [{ path: "NOTES.md", content: "# Notes\n" }],
      }) as never;
    await expect(
      planFromDraft(
        draftOf({ profile: { app: "cli" }, pack: pack("web-next") }),
        { cache },
      ),
    ).rejects.toMatchObject({ code: "PACK_RECIPE_MISMATCH" });
    const { plan } = await planFromDraft(
      draftOf({ profile: { app: "cli" }, pack: pack("cli-typescript") }),
      { cache },
    );
    expect(plan.pack?.recipe).toBe("cli-typescript");
  });
  it("reports unsupported combinations with the existing failure codes and never consults metadata on the verified channel", async () => {
    const cache = await freshCache();
    for (const [sources, code] of [
      [
        { profile: { app: "cli" }, explicitRequirements: { rendering: "ssr" } },
        "SSR_APP_CONFLICT",
      ],
      [
        { profile: { app: "mobile" }, features: ["backend", "auth"] },
        "NATIVE_AUTH_UNSUPPORTED",
      ],
      [
        {
          profile: { app: "web" },
          explicitRequirements: { connectivity: "local-first" },
        },
        "OFFLINE_SERVER_UNSUPPORTED",
      ],
      [
        { profile: { app: "web" }, features: ["auth"] },
        "AUTH_GROUP_UNAVAILABLE",
      ],
    ] as const)
      await expect(
        planFromDraft(draftOf(sources as never), {
          cache,
          // A transport that would fail the test if consulted.
          transport: async () => {
            throw new Error("metadata consulted");
          },
        }),
      ).rejects.toMatchObject({ code });
  });
  it("honors cancellation before any resolution begins", async () => {
    const cache = await freshCache();
    const controller = new AbortController();
    controller.abort();
    let requests = 0;
    await expect(
      planFromDraft(draftOf({ channel: "fresh" }), {
        cache,
        signal: controller.signal,
        transport: async () => {
          requests++;
          return {};
        },
      }),
    ).rejects.toMatchObject({ code: "CANCELLED", exitCode: 130 });
    expect(requests).toBe(0);
  });
  it("plans the Next recipe from an explicit frozen snapshot with the same identity as the flag path", async () => {
    const fixture = await registryFixture();
    const root = await scratch();
    const snapshot = await resolveSnapshot(fixture.catalog, {
      cache: await freshCache(),
      adapters: ["next"],
      transport: fixture.transport,
      sdkTransport: async () => fixture.sdk.tarball,
    });
    await writeFile(root.path("snapshot.json"), JSON.stringify(snapshot));
    const cache = await freshCache();
    const typed = await planFromDraft(
      draftOf({ profile: { app: "web" }, adapter: "next", snapshot }),
      { cache },
    );
    const flags = await planFromDraft(
      await draftFromOptions({
        app: "web",
        setup: "next",
        snapshot: root.path("snapshot.json"),
      }),
      { cache },
    );
    expect(typed.snapshot).toBe("explicit");
    expect(typed.plan.recipe).toBe("web-next");
    expect(typed.plan.adapter).toBe("next");
    expect(typed.plan.requirements?.rendering).toBe("ssr");
    expect(flags.plan.id).toBe(typed.plan.id);
    expect(planScope(flags.plan)).toEqual(planScope(typed.plan));
  });
});

describe("verified snapshot scope", () => {
  it("falls back to bundled pins when the promoted scope no longer matches, never trusting it silently", async () => {
    const cache = await freshCache();
    const draft = draftOf({ profile: { app: "cli" } });
    const first = await planFromDraft(draft, { cache });
    expect(first).toMatchObject({ snapshot: "bundled", scopeFallback: "none" });
    // Fixture evidence exercises scope selection; it does not claim a real run.
    const files = textSources({ "package-lock.json": "{}" });
    const artifact = captureArtifact(first.plan, files);
    await storeArtifact(artifact, files, cache);
    const stage = (name: string) => ({
      stage: name as "source",
      status: "passed" as const,
      detail: "Fixture stage for scope-selection tests",
      durationMs: 0,
      exitCode: 0,
    });
    const evidence: SetupEvidence = {
      schemaVersion: 1,
      kind: "setup-evidence",
      planId: first.plan.id,
      snapshotId: first.plan.snapshot.id,
      artifactId: artifact.id,
      lockDigest: artifact.lockDigest!,
      runtime: first.plan.runtime,
      suite: SETUP_SUITE,
      checkedAt: new Date().toISOString(),
      scope: planScope(first.plan),
      results: [
        "source",
        "install",
        "compatibility",
        "checks",
        "build",
        "replay",
        "package",
      ].map(stage),
    };
    const promoted = await promoteSnapshot(
      first.plan.snapshot,
      evidence,
      cache,
    );
    const same = await planFromDraft(draft, { cache });
    expect(same).toMatchObject({ snapshot: "verified", scopeFallback: "none" });
    expect(same.plan.snapshot.verification).toBe("verified");
    // A different requested quality is a different scope: the promoted
    // snapshot must not label this plan verified.
    const other = await planFromDraft(
      editDraft(draft, { profile: { quality: 5 } }),
      { cache },
    );
    expect(other).toMatchObject({
      snapshot: "bundled",
      scopeFallback: "bundled-pins",
    });
    expect(other.plan.snapshot.verification).toBe("unverified");
    expect(other.plan.snapshot.source).toBe("bundled");
    expect(other.plan.snapshot.evidence).toBeUndefined();
    // An explicitly chosen snapshot is kept for review but demoted.
    const explicit = await planFromDraft(
      draftOf({
        profile: { app: "cli", quality: 5 },
        snapshot: promoted,
      }),
      { cache },
    );
    expect(explicit.scopeFallback).toBe("marked-unverified");
    expect(explicit.plan.snapshot.id).toBe(promoted.id);
    expect(explicit.plan.snapshot.verification).toBe("unverified");
  });
});

describe("operation-scoped npm identity", () => {
  async function fakeNpm(version: string): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "pm-fake-npm-"));
    await mkdir(join(root, "bin"));
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ name: "npm", version }),
    );
    await writeFile(join(root, "bin", "npm-cli.js"), "");
    return join(root, "bin", "npm-cli.js");
  }
  it("reads a fresh identity per call and records it in each plan", async () => {
    const first = await fakeNpm("91.0.1");
    const second = await fakeNpm("92.0.2");
    const original = process.env.npm_execpath;
    try {
      process.env.npm_execpath = first;
      expect((await npmIdentity()).version).toBe("91.0.1");
      const one = await planFromDraft(draftOf({ profile: { app: "cli" } }), {
        cache: await freshCache(),
      });
      process.env.npm_execpath = second;
      expect((await npmIdentity()).version).toBe("92.0.2");
      const two = await planFromDraft(draftOf({ profile: { app: "cli" } }), {
        cache: await freshCache(),
      });
      expect(one.plan.runtime.npm).toBe("91.0.1");
      expect(two.plan.runtime.npm).toBe("92.0.2");
      expect(one.plan.id).not.toBe(two.plan.id);
    } finally {
      if (original === undefined) delete process.env.npm_execpath;
      else process.env.npm_execpath = original;
    }
  });
});
