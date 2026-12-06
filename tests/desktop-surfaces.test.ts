import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { describeRecipe, recipeIds } from "../src/application/recipes.js";
import { analyzeIntent, parseRequirements } from "../src/domain/intent.js";
import {
  DEFAULT_PROFILE,
  parseProfile,
  type Profile,
} from "../src/domain/profile.js";
import { parsePack } from "../src/generator/pack.js";
import { adapterFor, defaultAdapter } from "../src/setup/registry.js";
import { unobservedStages } from "../src/setup/verify.js";
import { changeField } from "../src/ui/fields.js";
import { catalog } from "./application-fixture.js";

const cycleApp = (from: Profile["app"], direction: 1 | -1) =>
  changeField({ ...DEFAULT_PROFILE, app: from }, "app", direction).app;
const execute = promisify(execFile);
const cli = resolve("src/cli/main.ts");
const run = (args: string[]) =>
  execute(process.execPath, ["--import", "tsx", cli, ...args], {
    env: { ...process.env, NO_COLOR: "1" },
  });

describe("Rust desktop across the product surfaces", () => {
  it("is a listed recipe served only by the built-in offline adapter", () => {
    expect(recipeIds).toContain("desktop-tauri");
    const detail = describeRecipe("desktop-tauri", catalog);
    expect(detail).toMatchObject({ app: "desktop", rendering: "spa" });
    expect(detail.adapters.map((a) => a.id)).toEqual(["builtin"]);
    expect(defaultAdapter("desktop")).toBe("builtin");
    expect(() => adapterFor("expo", "desktop")).toThrow(/support/);
    expect(detail.features.every((f) => !f.supported)).toBe(true);
  });
  it("accepts a literal template pack for the desktop recipe", () => {
    expect(
      parsePack({
        schemaVersion: 1,
        recipe: "desktop-tauri",
        files: [{ path: "brand.txt", content: "x" }],
      }).recipe,
    ).toBe("desktop-tauri");
  });
  it("never reports a native run or a Rust build it did not perform", () => {
    const stages = Object.fromEntries(
      unobservedStages({ app: "desktop", storage: "file" }).map((s) => [
        s.stage,
        s.status,
      ]),
    );
    expect(stages).toEqual({
      browser: "omitted",
      postgres: "omitted",
      native: "unavailable",
    });
  });
  it("rejects server-only features and server rendering", () => {
    const profile = parseProfile({ app: "desktop" });
    for (const feature of ["auth", "jobs", "uploads"] as const)
      expect(() =>
        analyzeIntent(profile, catalog, parseRequirements({}), [feature]),
      ).toThrow(/need a server/);
    expect(() =>
      analyzeIntent(
        profile,
        catalog,
        parseRequirements({ rendering: "ssr" }),
        [],
      ),
    ).toThrow(/SSR requires/);
  });
  it("is selectable in the interface after the extension", () => {
    expect(cycleApp("extension", 1)).toBe("desktop");
    expect(cycleApp("desktop", 1)).toBe("web");
  });
  it("generates a source-only project offline with deployment notes that match the app", async () => {
    const dir = await mkdtemp(join(tmpdir(), "project-maker-desktop-"));
    try {
      const out = await run([
        "new",
        "quiet-notes",
        "--app",
        "desktop",
        "--yes",
        "--json",
        "--output",
        dir,
      ]);
      expect(JSON.parse(out.stdout).recommendation).toMatchObject({
        recipe: "desktop-tauri",
      });
      const names = await readdir(join(dir, "quiet-notes"));
      expect(names).toEqual(
        expect.arrayContaining(["Cargo.toml", "crates", "src-tauri", "docs"]),
      );
      expect(names).not.toContain("node_modules");
      expect(names).not.toContain("target");
      const deployment = await readFile(
        join(dir, "quiet-notes/docs/DEPLOYMENT.md"),
        "utf8",
      );
      expect(deployment).toMatch(/notariz/i);
      expect(deployment).not.toMatch(/Docker|ECS|Expo|container/);
      const maintainer = await readFile(
        join(dir, "quiet-notes/docs/MAINTAINER.md"),
        "utf8",
      );
      expect(maintainer).toContain(`Tauri ${catalog.versions.tauri}`);
      expect(maintainer).toContain(`Rust ${catalog.versions.rust}`);
      expect(maintainer).not.toMatch(/Vite guide/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it("recommends from the command line with the preset", async () => {
    const out = await run(["recommend", "--preset", "desktop", "--json"]);
    expect(JSON.parse(out.stdout)).toMatchObject({
      recipe: "desktop-tauri",
      stack: ["Tauri 2", "Rust", "TypeScript"],
      storage: "file",
    });
  });
});
