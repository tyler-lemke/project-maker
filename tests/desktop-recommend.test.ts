import { describe, expect, it } from "vitest";
import { loadCatalog } from "../src/domain/catalog.js";
import { apps, parseProfile } from "../src/domain/profile.js";
import { recommend } from "../src/domain/recommend.js";

const catalog = await loadCatalog();
const desktop = (profile: Record<string, unknown> = {}) =>
  recommend(parseProfile({ app: "desktop", ...profile }), catalog);

describe("Rust desktop recommendation", () => {
  it("is a supported application type", () => {
    expect(apps).toContain("desktop");
  });
  it("recommends Tauri 2 as a client application that stores data in a local file", () => {
    const rec = desktop();
    expect(rec).toMatchObject({
      recipe: "desktop-tauri",
      topology: "client",
      storage: "file",
      localStorage: "file",
    });
    expect(rec.stack).toEqual(["Tauri 2", "Rust", "TypeScript"]);
    expect(rec.tooling).toContain("cargo test");
    expect(rec.tooling).not.toContain("Environment validation");
  });
  it("adds Rust tools as the quality slider rises, like the TypeScript tools", () => {
    expect(desktop({ quality: 10 }).tooling).not.toContain("Clippy");
    expect(desktop({ quality: 10 }).tooling).not.toContain("rustfmt");
    const balanced = desktop({ quality: 30 }).tooling;
    expect(balanced).toEqual(expect.arrayContaining(["rustfmt", "Clippy"]));
    expect(balanced).not.toContain("Strict Clippy lints");
    expect(desktop({ quality: 60 }).tooling).toContain("Strict Clippy lints");
    expect(desktop({ quality: 60 }).tooling).not.toContain("cargo audit");
    expect(desktop({ quality: 90 }).tooling).toContain("cargo audit");
  });
  it("recommends signed installers for a maintained app and local builds for a short one", () => {
    const decision = desktop({ lifetimeMonths: 12 }).decisions.find(
      (d) => d.category === "hosting",
    );
    expect(decision).toMatchObject({
      value: "managed",
      ruleId: "desktop-distribution",
    });
    expect(decision?.source).toMatch(/^https:\/\//);
    expect(desktop({ lifetimeMonths: 1 }).hosting).toBe("local");
  });
  it("stays honest about topology and storage at extreme scale", () => {
    const rec = desktop({
      dataGB: 1_000_000,
      users: 100_000_000,
      lifetimeMonths: 120,
      teamSize: 1000,
    });
    expect(rec).toMatchObject({ topology: "client", storage: "file" });
    expect(rec.considerations.join(" ")).toMatch(/synchronization/);
  });
  it("refuses server topologies and AWS guidance", () => {
    expect(() => desktop({ architecture: "modular" })).toThrow(
      /do not generate server/,
    );
    expect(() => desktop({ cloud: "aws" })).toThrow(/AWS deployment/);
  });
  it("pins the Rust toolchain and crates in the catalog and offers a preset", () => {
    for (const key of [
      "rust",
      "tauri",
      "tauriBuild",
      "serde",
      "serdeJson",
      "tauriCli",
      "tauriApi",
    ] as const)
      expect(catalog.versions[key], key).toMatch(/^\d+\.\d+\.\d+$/);
    const preset = catalog.presets.find((p) => p.id === "desktop");
    expect(preset?.profile.app).toBe("desktop");
    expect(recommend(parseProfile(preset?.profile), catalog).recipe).toBe(
      "desktop-tauri",
    );
  });
});
