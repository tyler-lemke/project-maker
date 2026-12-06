import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { editDraft } from "../src/application/intent.js";
import { describeRecipe, recipeIds } from "../src/application/recipes.js";
import { analyzeIntent, parseRequirements } from "../src/domain/intent.js";
import {
  DEFAULT_PROFILE,
  parseProfile,
  type Profile,
} from "../src/domain/profile.js";
import { changeField } from "../src/ui/fields.js";
import { parsePack } from "../src/generator/pack.js";
import { adapterFor, defaultAdapter } from "../src/setup/registry.js";
import { unobservedStages } from "../src/setup/verify.js";
import { catalog, draftOf } from "./application-fixture.js";

const cycleApp = (from: Profile["app"], direction: 1 | -1) =>
  changeField({ ...DEFAULT_PROFILE, app: from }, "app", direction).app;
const execute = promisify(execFile);
const cli = resolve("src/cli/main.ts");
const run = (args: string[]) =>
  execute(process.execPath, ["--import", "tsx", cli, ...args], {
    env: { ...process.env, NO_COLOR: "1" },
  });

describe("browser extension across the product surfaces", () => {
  it("is a listed recipe served only by the built-in offline adapter", () => {
    expect(recipeIds).toContain("extension-wxt");
    const detail = describeRecipe("extension-wxt", catalog);
    expect(detail).toMatchObject({ app: "extension", rendering: "spa" });
    expect(detail.adapters.map((a) => a.id)).toEqual(["builtin"]);
    expect(defaultAdapter("extension")).toBe("builtin");
    expect(() => adapterFor("vite", "extension")).toThrow(/support/);
    expect(
      describeRecipe("extension-wxt", catalog).features.every(
        (f) => !f.supported,
      ),
    ).toBe(true);
  });
  it("accepts a literal template pack for the extension recipe", () => {
    expect(
      parsePack({
        schemaVersion: 1,
        recipe: "extension-wxt",
        files: [{ path: "brand.txt", content: "x" }],
      }).recipe,
    ).toBe("extension-wxt");
  });
  it("never reports a real-browser run it did not perform", () => {
    const stages = Object.fromEntries(
      unobservedStages({ app: "extension", storage: "browser" }).map((s) => [
        s.stage,
        s.status,
      ]),
    );
    expect(stages).toEqual({
      browser: "unavailable",
      postgres: "omitted",
      native: "omitted",
    });
  });
  it("rejects server-only features instead of faking them", () => {
    const profile = parseProfile({ app: "extension" });
    for (const feature of ["auth", "jobs", "uploads"] as const)
      expect(() =>
        analyzeIntent(profile, catalog, parseRequirements({}), [feature]),
      ).toThrow(/need a server/);
    expect(() =>
      analyzeIntent(profile, catalog, parseRequirements({}), ["backend"]),
    ).toThrow(/backend/);
    expect(() =>
      analyzeIntent(
        profile,
        catalog,
        parseRequirements({ rendering: "ssr" }),
        [],
      ),
    ).toThrow(/SSR requires/);
  });
  it("is selectable in the interface and previewed like any other application", () => {
    expect(cycleApp("cli", 1)).toBe("extension");
    expect(cycleApp("extension", 1)).toBe("desktop");
    expect(cycleApp("web", -1)).toBe("desktop");
    const draft = editDraft(draftOf(), { profile: { app: "extension" } });
    expect(draft.profile.app).toBe("extension");
  });
  it("generates a source-only project from the command line, offline", async () => {
    const dir = await mkdtemp(join(tmpdir(), "project-maker-extension-"));
    try {
      const out = await run([
        "new",
        "tab-notes",
        "--app",
        "extension",
        "--yes",
        "--json",
        "--output",
        dir,
      ]);
      expect(JSON.parse(out.stdout).recommendation).toMatchObject({
        recipe: "extension-wxt",
      });
      const names = await readdir(join(dir, "tab-notes"));
      expect(names).toEqual(
        expect.arrayContaining(["wxt.config.ts", "entrypoints", "docs"]),
      );
      expect(names).not.toContain("node_modules");
      const deployment = await readFile(
        join(dir, "tab-notes/docs/DEPLOYMENT.md"),
        "utf8",
      );
      expect(deployment).toMatch(/chrome web store|extension stores/i);
      expect(deployment).not.toMatch(/Docker|ECS|Expo/);
      const maintainer = await readFile(
        join(dir, "tab-notes/docs/MAINTAINER.md"),
        "utf8",
      );
      expect(maintainer).toContain("WXT");
      expect(maintainer).not.toMatch(/Vite guide/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it("recommends from the command line with the preset", async () => {
    const out = await run(["recommend", "--preset", "extension", "--json"]);
    expect(JSON.parse(out.stdout)).toMatchObject({
      recipe: "extension-wxt",
      stack: ["WXT", "TypeScript", "Valibot"],
    });
  });
});
