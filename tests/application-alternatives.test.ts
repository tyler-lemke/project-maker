import { describe, expect, it } from "vitest";
import { alternativesFor } from "../src/application/alternatives.js";
import { describeEvidence } from "../src/application/evidence.js";
import { editDraft } from "../src/application/intent.js";
import { previewDraft } from "../src/application/preview.js";
import {
  describeRecipe,
  recipeCatalog,
  recipeIds,
} from "../src/application/recipes.js";
import type { Requirements } from "../src/domain/intent.js";
import { apps, architectures, parseProfile } from "../src/domain/profile.js";
import { analyzeIntent, parseRequirements } from "../src/domain/intent.js";
import { adapters } from "../src/setup/registry.js";
import { bundledSnapshot } from "../src/setup/resolver.js";
import { parseSnapshot, snapshotDigest } from "../src/setup/contracts.js";
import { catalog, draftOf, teamPolicy } from "./application-fixture.js";

describe("alternatives", () => {
  it("returns the current choice and distinct architectures in a stable order, each with a minimal selection patch", () => {
    const draft = draftOf({ profile: { app: "web", architecture: "auto" } });
    const { alternatives, excluded } = alternativesFor(draft);
    expect(excluded).toEqual([]);
    // "auto" already resolves to thin for this profile, so an explicit thin
    // choice would generate the same project and is not offered twice.
    expect(alternatives.map((a) => a.id)).toEqual([
      "current",
      "architecture:modular",
    ]);
    const modular = alternatives.find((a) => a.id === "architecture:modular")!;
    expect(modular.patch).toEqual({ profile: { architecture: "modular" } });
    // Applying the patch is an ordinary edit that changes only that field.
    const applied = editDraft(draft, modular.patch);
    expect({ ...applied.profile, architecture: "auto" }).toEqual(draft.profile);
    expect(applied.requirements).toEqual(draft.requirements);
    expect(applied.policies).toEqual(draft.policies);
    const preview = previewDraft(applied);
    if (preview.status !== "valid") throw new Error(preview.message);
    expect(preview.recommendation.recipe).toBe(modular.recommendation.recipe);
    expect(modular.evidence.status).toBe("not-assessed");
  });
  it("offers at most three choices, current first, when all are distinct", () => {
    const { alternatives } = alternativesFor(
      draftOf({ profile: { app: "api", architecture: "microservices" } }),
    );
    expect(alternatives.map((a) => a.id)).toEqual([
      "current",
      "architecture:thin",
      "architecture:modular",
    ]);
    expect(alternatives.map((a) => a.recommendation.recipe)).toEqual([
      "api-services",
      "api-thin",
      "api-modular",
    ]);
  });
  it("deduplicates choices that generate the same project", () => {
    const { alternatives } = alternativesFor(
      draftOf({
        profile: { app: "web" },
        explicitRequirements: { rendering: "ssr" },
      }),
    );
    // The Next recipe renders identically for thin and modular.
    expect(alternatives.map((a) => a.id)).toEqual(["current"]);
    expect(alternatives[0]).toMatchObject({
      adapter: "next",
      recommendation: { recipe: "web-next" },
    });
  });
  it("uses the same policies as planning and explains exclusions instead of hiding them", () => {
    const policies = [teamPolicy({ allowedAdapters: ["vite"] })];
    // The only default adapter for a CLI (builtin) is denied: a known exclusion.
    const cli = alternativesFor(draftOf({ profile: { app: "cli" }, policies }));
    expect(cli.alternatives).toEqual([]);
    expect(cli.excluded).toEqual([
      expect.objectContaining({
        id: "current",
        code: "POLICY_ADAPTER_DENIED",
        fields: ["adapter", "policies"],
      }),
    ]);
    const floored = alternativesFor(
      draftOf({
        profile: { app: "web", quality: 10 },
        policies: [teamPolicy({ minimumQuality: 95 })],
      }),
    );
    expect(floored.alternatives.length).toBeGreaterThan(0);
    for (const a of floored.alternatives) {
      expect(a.recommendation.profile.quality).toBe(95);
      expect(a.considerations).toContain("team requires quality 95 or higher.");
    }
  });
  it("lets an unexpected exception through instead of dropping the choice", () => {
    const broken = {
      ...draftOf({ profile: { app: "web" } }),
      requirements: null as unknown as Requirements,
    };
    expect(() => alternativesFor(broken)).toThrow(TypeError);
  });
});

describe("recipes", () => {
  it("cover every recipe the recommendation engine can produce, and nothing else", () => {
    const produced = new Set<string>();
    for (const app of apps)
      for (const architecture of architectures) {
        for (const rendering of ["spa", "ssr"] as const) {
          try {
            const analysis = analyzeIntent(
              parseProfile({ app, architecture }, catalog.defaultProfile),
              catalog,
              parseRequirements({ rendering }),
              [],
            );
            produced.add(analysis.recommendation.recipe);
          } catch {
            // Unsupported combinations produce no recipe.
          }
        }
      }
    expect([...produced].sort()).toEqual([...recipeIds].sort());
  });
  it("keeps the existing list shape and scopes adapter evidence to the exact promoted adapter", () => {
    const listed = recipeCatalog(undefined);
    expect(Object.keys(listed)).toEqual([
      "recipes",
      "adapters",
      "features",
      "limitations",
    ]);
    expect(listed.recipes).toContain("web-next");
    expect(listed.adapters.map((a) => a.id)).toEqual(adapters.map((a) => a.id));
    for (const a of listed.adapters)
      expect(a.verification).toBe(
        "No promoted evidence for this runtime/policy",
      );
  });
  it("describes feature support with the analysis's own failures", () => {
    const web = describeRecipe("web-thin", catalog);
    expect(web.adapters.map((a) => a.id)).toEqual(["builtin", "vite"]);
    const feature = (id: string) => web.features.find((f) => f.id === id)!;
    expect(feature("backend")).toMatchObject({
      supported: false,
      reason: expect.stringContaining("already include a backend"),
    });
    expect(feature("uploads")).toMatchObject({
      supported: true,
      requires: ["auth"],
    });
    expect(
      describeRecipe("mobile-expo", catalog).features.find(
        (f) => f.id === "auth",
      ),
    ).toMatchObject({ supported: false });
    expect(
      describeRecipe("web-services", catalog).features.find(
        (f) => f.id === "jobs",
      ),
    ).toMatchObject({ supported: false });
    const next = describeRecipe("web-next", catalog);
    expect(next.adapters.map((a) => a.id)).toEqual(["next"]);
    expect(next.rendering).toBe("ssr");
    expect(next.limitations).toContain(
      "No recommendation is a capacity guarantee",
    );
  });
  it("rejects an unknown recipe with the available identifiers", () => {
    expect(() => describeRecipe("web-rails", catalog)).toThrow(
      expect.objectContaining({
        code: "UNKNOWN_RECIPE",
        message: expect.stringContaining("web-next"),
      }),
    );
    expect(() => describeRecipe("__proto__", catalog)).toThrow(
      /Unknown recipe/,
    );
  });
});

describe("evidence presentation", () => {
  it("never presents bundled pins, unverified candidates or another recipe's evidence as proof", () => {
    expect(describeEvidence().status).toBe("not-assessed");
    const bundled = bundledSnapshot(catalog);
    expect(describeEvidence(bundled)).toMatchObject({ status: "bundled-pins" });
    expect(describeEvidence(bundled).detail).toMatch(/not proof/);
    const changed = {
      ...bundled,
      source: "registry" as const,
      checkedAt: "2026-10-04T00:00:00.000Z",
    };
    const candidate = parseSnapshot({
      ...changed,
      id: snapshotDigest(changed),
    });
    expect(describeEvidence(candidate).status).toBe("unverified-candidate");
    expect(describeEvidence(candidate).label).toContain("2026-10-04");
    expect(
      describeRecipe("cli-typescript", catalog, bundled).evidence.status,
    ).toBe("bundled-pins");
  });
});
