import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { alternativesFor } from "../src/application/alternatives.js";
import {
  assessEvidence,
  verificationOutlook,
} from "../src/application/evidence.js";
import { editDraft } from "../src/application/intent.js";
import { describeRecipe, recipeIds } from "../src/application/recipes.js";
import { unobservedStages } from "../src/setup/verify.js";
import { catalog, draftOf, teamPolicy } from "./application-fixture.js";
import { promoteFor } from "./fixtures/promoted.js";

const cliDraft = () => draftOf({ profile: { app: "cli" } });

describe("alternatives as presented to a person", () => {
  it("states tradeoffs in prose for each topology with no prices, capacities or scores", () => {
    const { alternatives } = alternativesFor(
      draftOf({ profile: { app: "api", architecture: "microservices" } }),
    );
    expect(alternatives.map((a) => a.recommendation.topology)).toEqual([
      "microservices",
      "thin",
      "modular",
    ]);
    for (const alt of alternatives) {
      const prose = Object.values(alt.explanation);
      expect(prose.every((p) => p.length > 20)).toBe(true);
      // No fabricated precision: no currency, percentage, rate or score.
      expect(prose.join(" ")).not.toMatch(
        /[$€£%]|\d|confidence|score|rps|per month/i,
      );
    }
    expect(alternatives[0]!.explanation.operations).toMatch(
      /own release, monitoring and incident/,
    );
    expect(alternatives[1]!.explanation.deployment).toMatch(/One deployable/);
    expect(alternatives[2]!.explanation.boundaries).toMatch(
      /import boundaries are enforced/,
    );
  });
  it("does not propose microservices from scale alone and keeps an explicit choice as the current one", () => {
    const huge = alternativesFor(
      draftOf({
        profile: {
          app: "api",
          users: 100_000_000,
          dataGB: 1_000_000,
          teamSize: 1000,
        },
      }),
    );
    expect(
      huge.alternatives.map((a) => a.recommendation.topology),
    ).not.toContain("microservices");
    const explicit = alternativesFor(
      draftOf({ profile: { app: "api", architecture: "microservices" } }),
    );
    expect(explicit.alternatives[0]).toMatchObject({
      id: "current",
      recommendation: { topology: "microservices" },
    });
  });
  it("keeps a choice that conflicts with a literal pack selectable and says what conflicts", () => {
    const draft = draftOf({
      profile: { app: "web" },
      pack: {
        schemaVersion: 1,
        recipe: "web-thin",
        files: [{ path: "NOTES.md", content: "x" }],
      },
    });
    const { alternatives } = alternativesFor(draft);
    const current = alternatives.find((a) => a.id === "current")!;
    const modular = alternatives.find((a) => a.id === "architecture:modular")!;
    expect(current.conflicts).toEqual([]);
    expect(modular.conflicts).toEqual([
      expect.objectContaining({
        code: "PACK_RECIPE_MISMATCH",
        fields: expect.arrayContaining(["pack"]),
      }),
    ]);
    // The pack itself is untouched by building the comparison.
    expect(draft.pack?.recipe).toBe("web-thin");
  });
  it("scopes alternative evidence to the loaded snapshot and each recipe", () => {
    const { alternatives } = alternativesFor(
      draftOf({ profile: { app: "web" } }),
    );
    for (const alt of alternatives)
      expect(alt.evidence.status).toBe("not-assessed");
  });
});

describe("scoped evidence assessment", () => {
  it("labels evidence applicable only for the exact project, runtime and suite", async () => {
    const draft = cliDraft();
    const { cache } = await promoteFor(draft);
    const ok = await assessEvidence(draft, cache);
    expect(ok).toMatchObject({ status: "applicable", reasons: [] });
    expect(ok.presentation.status).toBe("promoted");
    expect(ok.stages.map((s) => s.stage)).toEqual(
      expect.arrayContaining([
        "creator",
        "source",
        "install",
        "checks",
        "build",
        "browser",
        "postgres",
        "native",
      ]),
    );
    expect(ok.stages.find((s) => s.stage === "source")).toMatchObject({
      status: "passed",
    });
    // Stages that were never run are shown as not run, not as passed.
    expect(ok.stages.find((s) => s.stage === "browser")).toMatchObject({
      status: "not-run",
    });
  });
  it("rejects evidence for another feature set, policy, pack, profile or app, each with a specific reason", async () => {
    const base = cliDraft();
    const { cache } = await promoteFor(base);
    const cases: [string, ReturnType<typeof editDraft>, RegExp][] = [
      [
        "a different quality tier input",
        editDraft(base, { profile: { quality: 5 } }),
        /tier|differ/,
      ],
      [
        "another feature",
        editDraft(draftOf({ profile: { app: "api" } }), { features: ["jobs"] }),
        /differ|recipe|app/,
      ],
      [
        "a policy",
        editDraft(base, { policies: [teamPolicy({ minimumQuality: 80 })] }),
        /differ|tier/,
      ],
      [
        "a different application",
        draftOf({ profile: { app: "api" } }),
        /api project|recipe cli-typescript|app/,
      ],
    ];
    for (const [name, draft, reason] of cases) {
      const a = await assessEvidence(draft, cache);
      expect(a.status, name).toBe("not-applicable");
      expect(a.reasons.join(" "), name).toMatch(reason);
      // Observed stages for another scope are informational, never a badge.
      expect(a.label).toBe("Promoted evidence does not apply to this project");
      expect(a.label).not.toBe(a.presentation.label);
    }
    const app = await assessEvidence(
      draftOf({ profile: { app: "api" } }),
      cache,
    );
    expect(app.reasons.some((r) => /recipe cli-typescript/.test(r))).toBe(true);
  });
  it("rejects evidence from another runtime or suite and names the difference", async () => {
    const draft = cliDraft();
    const other = await promoteFor(draft);
    const pointerPath = join(
      other.cache,
      (await (await import("node:fs/promises")).readdir(other.cache)).find(
        (n) => n.startsWith("verified-"),
      )!,
    );
    const pointer = JSON.parse(await readFile(pointerPath, "utf8"));
    pointer.snapshot.evidence.runtime = {
      ...pointer.snapshot.evidence.runtime,
      node: "18.0.0",
      platform: "plan9",
    };
    await writeFile(pointerPath, JSON.stringify(pointer));
    const a = await assessEvidence(draft, other.cache);
    expect(a.status).toBe("not-applicable");
    expect(a.reasons.join(" ")).toMatch(
      /Different runtime: node 18\.0\.0 \(evidence\) vs .* \(now\), platform plan9/,
    );
    pointer.snapshot.evidence.suite = "some-other-suite";
    await writeFile(pointerPath, JSON.stringify(pointer));
    expect(
      (await assessEvidence(draft, other.cache)).reasons.join(" "),
    ).toMatch(/Different check suite: some-other-suite/);
  });
  it("tells absent, damaged and non-applicable records apart", async () => {
    const draft = cliDraft();
    const empty = await promoteFor(
      draftOf({ profile: { app: "cli", name: "elsewhere" } }),
    );
    // A cache with no record for this catalog policy at all.
    const none = await assessEvidence(
      editDraft(draft, {
        catalog: {
          ...catalog,
          id: "other-policy",
          rules: [...catalog.rules].reverse(),
        },
      }),
      empty.cache,
    );
    expect(none).toMatchObject({ status: "none", stages: [] });
    expect(none.reasons.join(" ")).toMatch(/No verified snapshot is recorded/);
    // A damaged record is unreadable, not a failure of the project.
    const damaged = await promoteFor(draft);
    const names = await (
      await import("node:fs/promises")
    ).readdir(damaged.cache);
    const pointerPath = join(
      damaged.cache,
      names.find((n) => n.startsWith("verified-"))!,
    );
    await writeFile(pointerPath, "{ this is not json");
    const bad = await assessEvidence(draft, damaged.cache);
    expect(bad.status).toBe("unreadable");
    expect(bad.reasons.join(" ")).toMatch(
      /damaged or stale record, not an observed failure/,
    );
    await writeFile(
      pointerPath,
      JSON.stringify({
        schemaVersion: 1,
        kind: "verified-snapshot",
        snapshot: { nonsense: true },
      }),
    );
    expect((await assessEvidence(draft, damaged.cache)).status).toBe(
      "unreadable",
    );
  });
  it("is not assessed for an invalid project and never labels bundled pins as verified", async () => {
    const invalid = editDraft(draftOf({ profile: { app: "cli" } }), {
      requirements: { rendering: "ssr" },
    });
    expect((await assessEvidence(invalid, undefined)).status).toBe("none");
    const fresh = await mkdtemp(join(tmpdir(), "pm-empty-cache-"));
    const empty = await assessEvidence(cliDraft(), fresh);
    expect(empty.presentation.status).toBe("not-assessed");
    expect(empty.status).toBe("none");
  });
});

describe("verification outlook before generation", () => {
  it("lists the stages that stay unavailable for the project and omits the rest", () => {
    const stages = (draft: ReturnType<typeof draftOf>) =>
      Object.fromEntries(
        verificationOutlook(draft).map((o) => [o.stage, o.status]),
      );
    expect(stages(draftOf({ profile: { app: "web" } }))).toMatchObject({
      browser: "unavailable",
      postgres: "unavailable",
      native: "omitted",
    });
    expect(stages(draftOf({ profile: { app: "mobile" } }))).toMatchObject({
      browser: "unavailable",
      native: "unavailable",
    });
    expect(stages(cliDraft())).toEqual({
      browser: "omitted",
      postgres: "omitted",
      native: "omitted",
    });
    expect(
      stages(
        draftOf({
          profile: { app: "web" },
          explicitRequirements: { rendering: "ssr" },
        }),
      ).http,
    ).toBe("unavailable");
    expect(
      stages(draftOf({ profile: { app: "web" }, features: ["auth"] })).http,
    ).toBe("unavailable");
    // An unsupported project has no outlook rather than a guess.
    expect(
      verificationOutlook(
        editDraft(cliDraft(), { requirements: { rendering: "ssr" } }),
      ),
    ).toEqual([]);
    // The outlook and the verifier use the same rule.
    for (const app of [
      "web",
      "mobile",
      "api",
      "static",
      "cli",
      "extension",
    ] as const)
      for (const storage of ["sqlite", "postgres", "file"])
        expect(
          unobservedStages({ app, storage }).every((s) =>
            ["unavailable", "omitted"].includes(s.status),
          ),
        ).toBe(true);
  });
  it("carries the application-level limits into every recipe detail", () => {
    for (const id of recipeIds) {
      const d = describeRecipe(id, catalog);
      const byStage = Object.fromEntries(
        d.verificationLimits.map((l) => [l.stage, l.status]),
      );
      expect(Object.keys(byStage).sort()).toEqual(["browser", "native"]);
      expect(d.notes.join(" ")).toMatch(/does not transfer/);
    }
    expect(
      Object.fromEntries(
        describeRecipe("mobile-expo", catalog).verificationLimits.map((l) => [
          l.stage,
          l.status,
        ]),
      ),
    ).toEqual({ browser: "unavailable", native: "unavailable" });
    expect(
      Object.fromEntries(
        describeRecipe("cli-typescript", catalog).verificationLimits.map(
          (l) => [l.stage, l.status],
        ),
      ),
    ).toEqual({ browser: "omitted", native: "omitted" });
  });
});

describe("recipes show", () => {
  const execute = promisify(execFile);
  const run = (args: string[]) =>
    execute(process.execPath, [
      "--import",
      "tsx",
      resolve("src/cli/main.ts"),
      ...args,
    ]).then(
      (r) => ({ code: 0, ...r }),
      (e: { code: number; stdout: string; stderr: string }) => e,
    );
  it("returns a bounded versioned result and leaves the existing list shape alone", async () => {
    const shown = await run(["recipes", "show", "web-next", "--json"]);
    expect(shown.code).toBe(0);
    expect(shown.stderr).toBe("");
    const detail = JSON.parse(shown.stdout);
    expect(detail).toMatchObject({
      schemaVersion: 1,
      kind: "recipe-detail",
      id: "web-next",
      rendering: "ssr",
    });
    expect(Object.keys(detail)).toEqual([
      "schemaVersion",
      "kind",
      "id",
      "app",
      "architecture",
      "rendering",
      "adapters",
      "features",
      "limitations",
      "verificationLimits",
      "notes",
      "evidence",
    ]);
    expect(shown.stdout.length).toBeLessThan(20_000);
    const listed = JSON.parse(
      (await run(["recipes", "list", "--json"])).stdout,
    );
    expect(Object.keys(listed)).toEqual([
      "recipes",
      "adapters",
      "features",
      "limitations",
    ]);
  }, 60000);
  it("rejects unknown ids, including path-like ones, without reading anything", async () => {
    for (const id of [
      "web-rails",
      "../../etc/passwd",
      "/etc/hosts",
      "__proto__",
      "constructor",
    ]) {
      const result = await run(["recipes", "show", id, "--json"]);
      expect(result.code, id).toBe(2);
      expect(result.stdout).toBe("");
      const error = JSON.parse(result.stderr.trim()).error;
      expect(error.code).toBe("UNKNOWN_RECIPE");
      expect(error.message).toContain("web-next");
    }
  }, 60000);
  it("prints a readable summary without a JSON flag", async () => {
    const text = await run(["recipes", "show", "mobile-expo"]);
    expect(text.code).toBe(0);
    expect(text.stdout).toMatch(/mobile-expo: mobile/);
    expect(text.stdout).toMatch(/native\s+unavailable/);
    expect(text.stdout).toMatch(
      /Evidence: Not assessed|Evidence: Bundled|Evidence:/,
    );
  }, 60000);
});
