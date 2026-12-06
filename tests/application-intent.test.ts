import { describe, expect, it } from "vitest";
import { draftFromOptions } from "../src/cli/intent-options.js";
import {
  analyzeDraft,
  editDraft,
  effectiveIntent,
} from "../src/application/intent.js";
import { previewDraft } from "../src/application/preview.js";
import { ProjectError } from "../src/domain/errors.js";
import type { Requirements } from "../src/domain/intent.js";
import {
  catalog,
  draftOf,
  scratch,
  teamPolicy,
} from "./application-fixture.js";

describe("typed draft initialization and edits", () => {
  it("layers defaults, preset, imported intent and explicit values, then lets edits win without rereading flags", async () => {
    const files = await scratch({
      "intent.json": {
        schemaVersion: 2,
        profile: { app: "static", users: 50000, quality: 20 },
        requirements: {
          sharing: "shared",
          workload: "read-heavy",
          concurrency: 50,
        },
        features: ["jobs"],
      },
    });
    const flags = {
      preset: "startup",
      profile: files.path("intent.json"),
      quality: "5",
      teamSize: "7",
      workload: "write-heavy",
    };
    const draft = await draftFromOptions(flags, "demo");
    // preset startup: dataGB 50, lifetime 36, quality 70, team 4, users 10000.
    // The import overrides app/users/quality; flags override quality/team size.
    expect(draft.profile).toMatchObject({
      name: "demo",
      app: "static",
      dataGB: 50,
      users: 50000,
      lifetimeMonths: 36,
      quality: 5,
      teamSize: 7,
      architecture: "auto",
      cloud: "auto",
    });
    expect(draft.requirements).toMatchObject({
      sharing: "shared",
      workload: "write-heavy",
      concurrency: 50,
    });
    expect(draft.features).toEqual(["jobs"]);
    const edited = editDraft(draft, {
      profile: { quality: 99 },
      requirements: { workload: "batch" },
    });
    expect(edited.profile.quality).toBe(99);
    expect(edited.requirements.workload).toBe("batch");
    expect(edited.requirements.sharing).toBe("shared");
    expect(edited.features).toEqual(["jobs"]);
    expect(edited.inputRevision).toBe(draft.inputRevision + 1);
    // Drafts are immutable values: the original keeps its flag-derived state.
    expect(draft.profile.quality).toBe(5);
    expect(draft.requirements.workload).toBe("write-heavy");
  });
  it("matches the Next adapter's implied server rendering unless rendering was explicit", () => {
    expect(draftOf({ adapter: "next" }).requirements.rendering).toBe("ssr");
    expect(
      draftOf({
        adapter: "next",
        explicitRequirements: { rendering: "spa" },
      }).requirements.rendering,
    ).toBe("spa");
  });
  it("rejects unknown presets, adapters and feature lists with the established codes", () => {
    expect(() => draftOf({ preset: "nope" })).toThrow(/Unknown preset/);
    expect(() => draftOf({ adapter: "nope" })).toThrow(/Setup adapter nope/);
    expect(() => draftOf({ features: ["auth", "auth"] })).toThrow(
      /unique feature/,
    );
    expect(() =>
      draftOf({
        policies: Array.from({ length: 11 }, (_, i) => teamPolicy({}, `p${i}`)),
      }),
    ).toThrow(/At most 10/);
  });
});

describe("pure preview", () => {
  it("keeps requested values separate from policy-effective values and never mutates the draft", () => {
    const draft = draftOf({
      profile: { app: "web", quality: 30 },
      policies: [
        teamPolicy({ minimumQuality: 90, preferredArchitecture: "modular" }),
      ],
    });
    const before = structuredClone(draft);
    const preview = previewDraft(draft);
    if (preview.status !== "valid") throw new Error(preview.message);
    expect(draft).toEqual(before);
    expect(preview.requested.profile.quality).toBe(30);
    expect(preview.effective.profile).toMatchObject({
      quality: 90,
      architecture: "modular",
    });
    expect(preview.qualityFloor).toEqual({
      requested: 30,
      effective: 90,
      reasons: ["team requires quality 90 or higher."],
    });
    expect(preview.adjustments.map((a) => a.field)).toEqual([
      "quality",
      "architecture",
    ]);
    expect(preview.recommendation.qualityTier).toBe("rigorous");
    expect(preview.recommendation.considerations).toContain(
      "team requires quality 90 or higher.",
    );
    expect(preview.evidence.status).toBe("not-assessed");
  });
  it("distinguishes explicit features from dependencies the analysis added", () => {
    const uploads = previewDraft(
      draftOf({ profile: { app: "web" }, features: ["uploads"] }),
    );
    if (uploads.status !== "valid") throw new Error(uploads.message);
    expect(uploads.featureReasons).toEqual([
      expect.objectContaining({ id: "auth", source: "implied" }),
      { id: "uploads", source: "explicit", reason: "Selected explicitly." },
    ]);
    expect(uploads.featureReasons[0]?.reason).toMatch(/uploads/i);
    const shared = previewDraft(
      draftOf({
        profile: { app: "mobile" },
        explicitRequirements: { sharing: "shared" },
      }),
    );
    if (shared.status !== "valid") throw new Error(shared.message);
    expect(shared.featureReasons).toEqual([
      expect.objectContaining({ id: "backend", source: "implied" }),
    ]);
    // The same dependency chosen explicitly is not reported as implied.
    const explicit = previewDraft(
      draftOf({
        profile: { app: "mobile" },
        explicitRequirements: { sharing: "shared" },
        features: ["backend"],
      }),
    );
    if (explicit.status !== "valid") throw new Error(explicit.message);
    expect(explicit.featureReasons[0]?.source).toBe("explicit");
    expect(explicit.requested.features).toEqual(["backend"]);
  });
  it("selects the setup adapter from requirements and reports viable adapters and channels", () => {
    const ssr = previewDraft(
      draftOf({
        profile: { app: "web" },
        explicitRequirements: { rendering: "ssr" },
      }),
    );
    if (ssr.status !== "valid") throw new Error(ssr.message);
    expect(ssr.setup.adapter).toEqual({
      adapter: "next",
      basis: "requirement",
    });
    expect(ssr.setup.required).toBe("next");
    expect(ssr.setup.adapters.filter((a) => a.viable).map((a) => a.id)).toEqual(
      ["next"],
    );
    const restricted = previewDraft(
      draftOf({
        profile: { app: "web" },
        policies: [
          teamPolicy({
            allowedAdapters: ["builtin"],
            allowedChannels: ["verified"],
          }),
        ],
      }),
    );
    if (restricted.status !== "valid") throw new Error(restricted.message);
    expect(
      restricted.setup.adapters.filter((a) => a.viable).map((a) => a.id),
    ).toEqual(["builtin"]);
    expect(
      restricted.setup.adapters.find((a) => a.id === "vite")?.reason,
    ).toMatch(/does not allow setup adapter vite/);
    expect(restricted.setup.channels).toEqual([
      expect.objectContaining({ id: "verified", viable: true, selected: true }),
      expect.objectContaining({
        id: "fresh",
        viable: false,
        reason: expect.stringContaining("fresh channel"),
      }),
    ]);
  });
  it.each([
    [
      "SSR for a non-web app",
      { profile: { app: "cli" }, explicitRequirements: { rendering: "ssr" } },
      "SSR_APP_CONFLICT",
      ["requirements.rendering", "profile.app"],
    ],
    [
      "native authentication",
      { profile: { app: "mobile" }, features: ["auth"] },
      "FEATURE_BACKEND_REQUIRED",
      ["features", "profile.app"],
    ],
    [
      "native authentication behind a backend",
      { profile: { app: "mobile" }, features: ["backend", "auth"] },
      "NATIVE_AUTH_UNSUPPORTED",
      ["features", "profile.app"],
    ],
    [
      "a backend feature on a server app",
      { profile: { app: "web" }, features: ["backend"] },
      "BACKEND_APP_CONFLICT",
      ["features", "profile.app"],
    ],
    [
      "offline shared synchronization",
      {
        profile: { app: "mobile" },
        explicitRequirements: {
          connectivity: "local-first",
          sharing: "shared",
        },
      },
      "SYNC_UNSUPPORTED",
      ["requirements.connectivity", "requirements.sharing"],
    ],
    [
      "an offline server application",
      {
        profile: { app: "web" },
        explicitRequirements: { connectivity: "local-first" },
      },
      "OFFLINE_SERVER_UNSUPPORTED",
      ["requirements.connectivity", "profile.app"],
    ],
    [
      "server modules on services",
      {
        profile: { app: "api", architecture: "microservices" },
        features: ["jobs"],
      },
      "FEATURE_TOPOLOGY_UNSUPPORTED",
      ["features", "profile.architecture"],
    ],
    [
      "an adapter the policy denies",
      {
        profile: { app: "web" },
        adapter: "vite",
        policies: [teamPolicy({ allowedAdapters: ["builtin"] })],
      },
      "POLICY_ADAPTER_DENIED",
      ["adapter", "policies"],
    ],
    [
      "a channel the policy denies",
      {
        channel: "fresh",
        policies: [teamPolicy({ allowedChannels: ["verified"] })],
      },
      "POLICY_CHANNEL_DENIED",
      ["channel", "policies"],
    ],
    [
      "policies that pin one package differently",
      {
        policies: [
          teamPolicy({ versions: { typescript: "5.9.3" } }, "a"),
          teamPolicy({ versions: { typescript: "5.9.4" } }, "b"),
        ],
      },
      "POLICY_PIN_CONFLICT",
      ["policies"],
    ],
    [
      "the Next adapter without SSR",
      {
        profile: { app: "web" },
        adapter: "next",
        explicitRequirements: { rendering: "spa" },
      },
      "SSR_REQUIRED",
      ["adapter", "requirements.rendering"],
    ],
    [
      "SSR on another adapter",
      {
        profile: { app: "web" },
        adapter: "vite",
        explicitRequirements: { rendering: "ssr" },
      },
      "REQUIREMENT_ADAPTER_CONFLICT",
      ["adapter", "requirements.rendering"],
    ],
  ] as const)(
    "reports %s as a tagged failure with controlling fields",
    (_, sources, code, fields) => {
      const result = previewDraft(draftOf(sources as never));
      expect(result).toMatchObject({ status: "invalid", code, fields });
      expect(
        result.status === "invalid" && result.message.length,
      ).toBeGreaterThan(10);
    },
  );
  it("reports an out-of-range committed edit with the controlling field instead of throwing", () => {
    const edited = editDraft(draftOf(), {
      profile: { quality: 150, teamSize: 0 },
    });
    expect(previewDraft(edited)).toMatchObject({
      status: "invalid",
      code: "INVALID_PROFILE",
      fields: ["profile.quality", "profile.teamSize"],
      inputRevision: 1,
    });
    expect(
      previewDraft(
        editDraft(edited, { profile: { quality: 50, teamSize: 3 } }),
      ),
    ).toMatchObject({ status: "valid", inputRevision: 2 });
  });
  it("does not disguise an unexpected programming exception as an invalid draft", () => {
    const broken = {
      ...draftOf(),
      requirements: null as unknown as Requirements,
    };
    expect(() => previewDraft(broken)).toThrow(TypeError);
    expect(() => previewDraft(broken)).not.toThrow(ProjectError);
  });
  it("shares one analysis with the recommend command and keeps its adapter-policy leniency", () => {
    const draft = draftOf({
      profile: { app: "cli" },
      policies: [teamPolicy({ allowedAdapters: ["vite"] })],
    });
    // recommend explains the stack without enforcing setup-adapter policy...
    expect(() => analyzeDraft(draft)).not.toThrow();
    expect(analyzeDraft(draft).effective.catalog.id).toBe(catalog.id);
    // ...while preview, which feeds Create, reports the denied adapter.
    expect(previewDraft(draft)).toMatchObject({
      status: "invalid",
      code: "POLICY_ADAPTER_DENIED",
    });
    expect(effectiveIntent(draft).profile.quality).toBe(draft.profile.quality);
  });
});
