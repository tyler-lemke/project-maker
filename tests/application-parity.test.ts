import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { draftFromOptions } from "../src/cli/intent-options.js";
import { effectiveIntent, editDraft } from "../src/application/intent.js";
import { planFromDraft } from "../src/application/planning.js";
import { previewDraft } from "../src/application/preview.js";
import { planScope } from "../src/setup/planner.js";
import { draftOf, scratch, teamPolicy } from "./application-fixture.js";

describe("command-line flags and typed requests describe the same project", () => {
  it.each([
    {
      name: "a policy floor with a modular preference",
      flags: (f: (n: string) => string) => ({
        app: "web",
        quality: "0",
        policy: [f("team.json")],
      }),
      typed: () => ({
        profile: { app: "web", quality: 0 },
        policies: [
          teamPolicy({ minimumQuality: 90, preferredArchitecture: "modular" }),
        ],
      }),
    },
    {
      name: "shared data on a client, which implies a backend",
      flags: () => ({ app: "mobile", sharing: "shared", workload: "batch" }),
      typed: () => ({
        profile: { app: "mobile" },
        explicitRequirements: { sharing: "shared", workload: "batch" },
      }),
    },
    {
      name: "an explicit server module on an API",
      flags: () => ({ app: "api", features: "jobs", users: "250000" }),
      typed: () => ({
        profile: { app: "api", users: 250000 },
        features: ["jobs"],
      }),
    },
    {
      name: "an imported intent overridden by a flag",
      flags: (f: (n: string) => string) => ({
        profile: f("intent.json"),
        teamSize: "9",
        workload: "write-heavy",
      }),
      typed: () => ({
        profile: { app: "static", users: 50000, teamSize: 9 },
        explicitRequirements: { sharing: "shared", workload: "write-heavy" },
        features: ["jobs"],
      }),
    },
  ])("$name", async ({ flags, typed }) => {
    const files = await scratch({
      "team.json": {
        schemaVersion: 1,
        id: "team",
        minimumQuality: 90,
        preferredArchitecture: "modular",
      },
      "intent.json": {
        schemaVersion: 2,
        profile: { app: "static", users: 50000 },
        requirements: { sharing: "shared" },
        features: ["jobs"],
      },
    });
    const cache = await mkdtemp(join(tmpdir(), "pm-parity-cache-"));
    const fromFlags = await draftFromOptions(flags(files.path));
    const fromTypes = draftOf(typed() as never);
    expect(effectiveIntent(fromFlags)).toEqual(effectiveIntent(fromTypes));
    expect(previewDraft(fromFlags)).toEqual(previewDraft(fromTypes));
    const a = await planFromDraft(fromFlags, { cache });
    const b = await planFromDraft(fromTypes, { cache });
    // Plan identity excludes creation time but covers every frozen input.
    expect(a.plan.id).toBe(b.plan.id);
    expect(planScope(a.plan)).toEqual(planScope(b.plan));
  });
  it("carries an interactive feature selection into the final plan", async () => {
    const draft = draftOf({ profile: { app: "api" } });
    const edited = editDraft(draft, { features: ["jobs"] });
    const { plan } = await planFromDraft(edited, {
      cache: await mkdtemp(join(tmpdir(), "pm-edit-cache-")),
    });
    expect(plan.features).toEqual(["jobs"]);
    expect(plan.layers.map((l) => l.id)).toContain("feature:jobs");
    expect(draft.features).toEqual([]);
  });
});

describe("module boundaries", () => {
  const forbidden = /from\s+["'](?:ink|react|react\/[^"']*|commander)["']/;
  async function sources(directory: string): Promise<string[]> {
    const found: string[] = [];
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) found.push(...(await sources(path)));
      else if (/\.tsx?$/.test(entry.name)) found.push(path);
    }
    return found;
  }
  it("keeps Ink, React and Commander out of domain, setup and application code", async () => {
    for (const area of ["domain", "setup", "application"])
      for (const file of await sources(join("src", area)))
        expect(
          forbidden.test(await readFile(file, "utf8")),
          relative(".", file),
        ).toBe(false);
  });
  it("keeps application services independent of the CLI and UI layers", async () => {
    for (const file of await sources(join("src", "application")))
      expect(
        /from\s+["']\.\.\/(?:cli|ui)\//.test(await readFile(file, "utf8")),
        relative(".", file),
      ).toBe(false);
  });
});
