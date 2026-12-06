import { describe, expect, it } from "vitest";
import { loadCatalog } from "../src/domain/catalog.js";
import { apps, parseProfile } from "../src/domain/profile.js";
import { recommend } from "../src/domain/recommend.js";

const catalog = await loadCatalog();
const extension = (profile: Record<string, unknown> = {}) =>
  recommend(parseProfile({ app: "extension", ...profile }), catalog);

describe("browser extension recommendation", () => {
  it("is a supported application type", () => {
    expect(apps).toContain("extension");
  });
  it("recommends WXT as a client application that stores data in the browser", () => {
    const rec = extension();
    expect(rec).toMatchObject({
      recipe: "extension-wxt",
      topology: "client",
      storage: "browser",
      localStorage: "browser",
    });
    expect(rec.stack).toEqual(["WXT", "TypeScript", "Valibot"]);
    expect(rec.tooling).not.toContain("Environment validation");
  });
  it("recommends store distribution for a maintained extension and local builds for a short one", () => {
    expect(extension({ lifetimeMonths: 12 }).hosting).toBe("managed");
    const decision = extension({ lifetimeMonths: 12 }).decisions.find(
      (d) => d.category === "hosting",
    );
    expect(decision).toMatchObject({
      value: "managed",
      ruleId: "extension-distribution",
    });
    expect(decision?.source).toMatch(/^https:\/\//);
    expect(extension({ lifetimeMonths: 1 }).hosting).toBe("local");
  });
  it("stays honest about topology, storage and hosting at extreme scale", () => {
    const rec = extension({
      dataGB: 1_000_000,
      users: 100_000_000,
      lifetimeMonths: 120,
      teamSize: 1000,
    });
    expect(rec).toMatchObject({ topology: "client", storage: "browser" });
    expect(rec.considerations.join(" ")).toMatch(/synchronization/);
  });
  it("refuses server topologies and AWS guidance", () => {
    expect(() => extension({ architecture: "microservices" })).toThrow(
      /do not generate server/,
    );
    expect(() => extension({ cloud: "aws" })).toThrow(/AWS deployment/);
  });
  it("pins the extension toolchain in the catalog and offers a preset", () => {
    expect(catalog.versions.wxt).toBe("0.21.5");
    expect(catalog.versions.valibot).toBe("1.6.0");
    const preset = catalog.presets.find((p) => p.id === "extension");
    expect(preset?.profile.app).toBe("extension");
    expect(recommend(parseProfile(preset?.profile), catalog).recipe).toBe(
      "extension-wxt",
    );
  });
});
