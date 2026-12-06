import { describe, expect, it } from "vitest";
import { loadCatalog, parseCatalog } from "../src/domain/catalog.js";
import { canonicalJson, digest } from "../src/domain/json.js";
import {
  DEFAULT_PROFILE,
  fromPosition,
  parseNumber,
  parseProfile,
  toPosition,
} from "../src/domain/profile.js";
import { recommend } from "../src/domain/recommend.js";
import { changeField } from "../src/ui/fields.js";

const catalog = await loadCatalog();
describe("opinionated decisions", () => {
  it("keeps a weekend product thin, local and SQLite", () => {
    const rec = recommend(
      parseProfile(catalog.presets.find((p) => p.id === "weekend")?.profile),
      catalog,
    );
    expect(rec).toMatchObject({
      recipe: "web-thin",
      storage: "sqlite",
      hosting: "local",
      qualityTier: "prototype",
    });
  });
  it("does not infer service ownership from customers or headcount", () => {
    expect(
      recommend(
        parseProfile({
          users: 10_000_000,
          teamSize: 1,
          lifetimeMonths: 1,
          cloud: "local",
        }),
        catalog,
      ).topology,
    ).toBe("thin");
    expect(
      recommend(parseProfile({ teamSize: 500, lifetimeMonths: 120 }), catalog)
        .topology,
    ).toBe("modular");
  });
  it("resolves explicit hosting before storage and explicit topology after rules", () => {
    const rec = recommend(
      parseProfile({
        lifetimeMonths: 0.25,
        dataGB: 0,
        users: 1,
        cloud: "aws",
        architecture: "thin",
      }),
      catalog,
    );
    expect(rec).toMatchObject({
      hosting: "aws",
      storage: "postgres",
      topology: "thin",
    });
    expect(
      recommend(parseProfile({ architecture: "microservices" }), catalog)
        .recipe,
    ).toBe("web-services");
  });
  it.each(["static", "mobile", "cli"] as const)(
    "keeps %s storage and topology honest even at extreme scale",
    (app) => {
      const rec = recommend(
        parseProfile({
          app,
          dataGB: 1_000_000,
          users: 100_000_000,
          lifetimeMonths: 120,
          teamSize: 1000,
        }),
        catalog,
      );
      expect(rec.topology).toBe(app === "cli" ? "thin" : "client");
      expect(rec.storage).toBe(
        app === "static" ? "browser" : app === "mobile" ? "device" : "file",
      );
      expect(() =>
        recommend(
          parseProfile({ app, architecture: "microservices" }),
          catalog,
        ),
      ).toThrow(/do not generate server/);
    },
  );
  it.each([
    [24, "prototype"],
    [25, "balanced"],
    [49, "balanced"],
    [50, "production"],
    [79, "production"],
    [80, "rigorous"],
  ] as const)("maps quality %s to %s", (quality, tier) => {
    expect(recommend(parseProfile({ quality }), catalog).qualityTier).toBe(
      tier,
    );
  });
  it("allows catalog changes without engine changes", () => {
    const custom = structuredClone(catalog);
    custom.rules = custom.rules.filter((rule) => rule.category !== "storage");
    const profile = parseProfile({
      dataGB: 25,
      lifetimeMonths: 1,
      users: 1,
      cloud: "local",
    });
    expect(recommend(profile, catalog).storage).toBe("postgres");
    expect(recommend(profile, parseCatalog(custom)).storage).toBe("sqlite");
  });
  it("retains custom distribution explanations for client-only recipes", () => {
    const custom = structuredClone(catalog);
    const rule = custom.rules.find((rule) => rule.id === "mobile-distribution");
    if (!rule) throw new Error("Missing fixture rule");
    rule.reason = "Our team distributes signed development builds.";
    expect(
      recommend(parseProfile({ app: "mobile" }), parseCatalog(custom))
        .decisions[0],
    ).toMatchObject({
      ruleId: rule.id,
      reason: rule.reason,
      source: rule.source,
    });
  });
  it("rejects incompatible final tuples instead of silently changing a custom policy", () => {
    const custom = structuredClone(catalog);
    custom.rules = [];
    expect(() =>
      recommend(parseProfile({ cloud: "managed" }), parseCatalog(custom)),
    ).toThrow(/SQLite/);
  });
});

describe("input and catalog contracts", () => {
  it.each([NaN, Infinity, -1, 1_000_001])("rejects invalid data %s", (dataGB) =>
    expect(() => parseProfile({ dataGB })).toThrow(),
  );
  it.each(["../oops", "CON", "nul", "hello world", "-bad", "Upper", ""])(
    "rejects unsafe project name %s",
    (name) => expect(() => parseProfile({ name })).toThrow(),
  );
  it.each(["12gb", "", "NaN", "Infinity", " 2", "2;echo"])(
    "rejects malformed numeric flag %s",
    (value) => expect(() => parseNumber(value, "users")).toThrow(),
  );
  it("rejects unknown fields and unresolved rule phases", () => {
    expect(() => parseProfile({ customers: 42 })).toThrow();
    const custom = structuredClone(catalog);
    const rule = custom.rules[0];
    if (!rule) throw new Error("Missing test rule");
    rule.when = [{ field: "topology", op: "eq", value: "thin" }];
    expect(() => parseCatalog(custom)).toThrow();
    expect(() => parseCatalog({ ...catalog, scripts: ["evil"] })).toThrow();
  });
  it("hashes JSON consistently across key order", () =>
    expect(digest(canonicalJson({ b: 2, a: [1] }))).toBe(
      digest(canonicalJson({ a: [1], b: 2 })),
    ));
  it.each(["not a url", "http://example.com/docs"])(
    "reports invalid documentation source %s as input failure",
    (source) => {
      const custom = structuredClone(catalog);
      if (!custom.rules[0]) throw new Error("Missing fixture rule");
      custom.rules[0].source = source;
      expect(() => parseCatalog(custom)).toThrowError(
        expect.objectContaining({ code: "INVALID_CATALOG", exitCode: 2 }),
      );
    },
  );
});

describe("real slider units", () => {
  it("covers zero and the independent expected log1p midpoint", () => {
    expect(fromPosition("dataGB", 0)).toBe(0);
    expect(fromPosition("dataGB", 1)).toBe(1_000_000);
    expect(fromPosition("dataGB", 0.5)).toBeCloseTo(
      Math.sqrt(1_000_001) - 1,
      8,
    );
  });
  it("covers audience and lifetime endpoints", () => {
    expect(fromPosition("users", 0)).toBe(1);
    expect(fromPosition("users", 1)).toBe(100_000_000);
    expect(fromPosition("users", 0.5)).toBe(10000);
    expect(fromPosition("lifetimeMonths", 0)).toBe(0.25);
    expect(fromPosition("lifetimeMonths", 1)).toBe(120);
    expect(toPosition("dataGB", 0)).toBe(0);
  });
  it("arrows change the selected physical field and Home reaches zero", () => {
    expect(changeField(DEFAULT_PROFILE, "dataGB", -1, "min").dataGB).toBe(0);
    expect(changeField(DEFAULT_PROFILE, "quality", 1).quality).toBe(70);
    expect(changeField(DEFAULT_PROFILE, "app", 1)).toMatchObject({
      app: "mobile",
      architecture: "auto",
      cloud: "auto",
    });
  });
  it("quality arrows can return to the exact original value", () => {
    expect(
      changeField(changeField(DEFAULT_PROFILE, "quality", 1), "quality", -1)
        .quality,
    ).toBe(DEFAULT_PROFILE.quality);
  });
  it.each([
    [4, 3, 5],
    [7, 5, 10],
    [1, 1, 2],
    [1000, 500, 1000],
  ])(
    "team arrows move in their intended direction from %s",
    (teamSize, previous, next) => {
      expect(
        changeField(parseProfile({ teamSize }), "teamSize", -1).teamSize,
      ).toBe(previous);
      expect(
        changeField(parseProfile({ teamSize }), "teamSize", 1).teamSize,
      ).toBe(next);
    },
  );
});
