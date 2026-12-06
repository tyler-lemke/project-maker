import { expect, it, vi } from "vitest";
import defaultCatalog from "../catalog/default.json" with { type: "json" };

// Any filesystem, process or network entry point used by the pure services
// fails the test and is recorded.
const effects = vi.hoisted(() => {
  const touched: string[] = [];
  const deny = (module: string) =>
    new Proxy(
      {},
      {
        get: (_target, key) => {
          if (typeof key === "symbol" || key === "then") return undefined;
          return (..._args: unknown[]) => {
            touched.push(`${module}.${key}`);
            throw new Error(`Effect attempted: ${module}.${key}`);
          };
        },
      },
    );
  return { touched, deny };
});
vi.mock("node:fs/promises", () => effects.deny("fs/promises"));
vi.mock("node:fs", () => effects.deny("fs"));
vi.mock("node:child_process", () => effects.deny("child_process"));
vi.mock("node:net", () => effects.deny("net"));
vi.mock("node:https", () => effects.deny("https"));

import {
  analyzeDraft,
  createDraft,
  editDraft,
  effectiveIntent,
} from "../src/application/intent.js";
import {
  previewDraft,
  previewRecommendation,
} from "../src/application/preview.js";
import { alternativesFor } from "../src/application/alternatives.js";
import {
  describeRecipe,
  recipeCatalog,
  recipeIds,
} from "../src/application/recipes.js";
import { describeEvidence } from "../src/application/evidence.js";
import { parseCatalog } from "../src/domain/catalog.js";
import { parsePolicy } from "../src/domain/policy.js";
import * as resolver from "../src/setup/resolver.js";
import * as runner from "../src/setup/runner.js";
import * as snapshots from "../src/setup/snapshots.js";

const catalog = parseCatalog(defaultCatalog);

it("preview, alternatives, recipes and edits perform no filesystem, process, network or resolver work", () => {
  const fetchSpy = vi.fn();
  vi.stubGlobal("fetch", fetchSpy);
  const spies = [
    vi.spyOn(resolver, "resolveSnapshot"),
    vi.spyOn(snapshots, "verifiedSnapshot"),
    vi.spyOn(runner, "npmIdentity"),
    vi.spyOn(runner, "runtimeIdentity"),
    vi.spyOn(runner, "runNode"),
  ];
  const policy = parsePolicy({
    schemaVersion: 1,
    id: "team",
    minimumQuality: 90,
    versions: { typescript: "5.9.3" },
  });
  const drafts = [
    createDraft({ catalog }),
    createDraft({
      catalog,
      channel: "fresh",
      offline: false,
      policies: [policy],
      features: ["uploads"],
    }),
    createDraft({
      catalog,
      profile: { app: "mobile" },
      explicitRequirements: { sharing: "shared" },
    }),
    createDraft({ catalog, adapter: "next" }),
    createDraft({ catalog, profile: { app: "cli" }, features: ["jobs"] }),
  ];
  for (const draft of drafts) {
    const edited = editDraft(draft, { requirements: { workload: "batch" } });
    for (const subject of [draft, edited]) {
      previewDraft(subject);
      effectiveIntent(subject);
      alternativesFor(subject);
      try {
        previewRecommendation(subject);
        analyzeDraft(subject);
      } catch {
        // Known incompatibilities are expected for some drafts.
      }
    }
  }
  recipeCatalog(undefined);
  for (const id of recipeIds) describeRecipe(id, catalog);
  describeEvidence();
  expect(effects.touched).toEqual([]);
  expect(fetchSpy).not.toHaveBeenCalled();
  for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});
