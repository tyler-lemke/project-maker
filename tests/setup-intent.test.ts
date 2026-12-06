import { mkdtemp, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import ts from "typescript";
import { expect, it } from "vitest";
import { loadCatalog } from "../src/domain/catalog.js";
import {
  analyzeIntent,
  parseIntent,
  parseRequirements,
} from "../src/domain/intent.js";
import {
  applyPolicies,
  enforceChannel,
  enforceAdapter,
  parsePolicy,
} from "../src/domain/policy.js";
import { DEFAULT_PROFILE, parseProfile } from "../src/domain/profile.js";
import { compose, textSources } from "../src/setup/compose.js";
import { diagnose } from "../src/setup/doctor.js";
import { planScope, setupPlan } from "../src/setup/planner.js";
import { bundledSnapshot, resolveSnapshot } from "../src/setup/resolver.js";
import { registryFixture } from "./setup-fixture.js";
import { snapshotDigest } from "../src/setup/contracts.js";
import { publishArtifact, captureArtifact } from "../src/setup/artifacts.js";
import { runNode } from "../src/setup/runner.js";

it("keeps legacy profiles compatible and normalizes real feature prerequisites", async () => {
  const catalog = await loadCatalog();
  const legacy = parseIntent({ app: "static" });
  expect(legacy.schemaVersion).toBe(2);
  expect(legacy.features).toEqual([]);
  const shared = analyzeIntent(
    legacy.profile,
    catalog,
    parseRequirements({ sharing: "shared" }),
    [],
  );
  expect(shared.features).toEqual(["backend"]);
  expect(shared.recommendation.stack).toContain("Fastify backend");
  const api = parseProfile({ app: "api", cloud: "local" });
  const uploads = analyzeIntent(api, catalog, parseRequirements({}), [
    "uploads",
  ]);
  expect(uploads.features).toEqual(["auth", "uploads"]);
  expect(uploads.recommendation.localStorage).toBe("postgres");
  expect(() =>
    analyzeIntent(
      legacy.profile,
      catalog,
      parseRequirements({ sharing: "shared", connectivity: "local-first" }),
      [],
    ),
  ).toThrow(/conflict handling/);
  expect(() =>
    analyzeIntent(
      parseProfile({ app: "mobile" }),
      catalog,
      parseRequirements({ sharing: "shared" }),
      ["auth"],
    ),
  ).toThrow(/Native authentication/);
  expect(() =>
    analyzeIntent(api, catalog, parseRequirements({ rendering: "ssr" }), []),
  ).toThrow(/SSR requires/);
  expect(() =>
    parseIntent({ schemaVersion: 2, profile: {}, features: ["jobs", "jobs"] }),
  ).toThrow(/unique/);
});
it("round-trips requirements, rejects unknown fields/bounds and distinguishes workloads without rewriting quality", async () => {
  const catalog = await loadCatalog();
  const profile = parseProfile({ quality: 25, users: 1000 });
  const intent = parseIntent({
    schemaVersion: 2,
    profile,
    requirements: { workload: "batch", concurrency: 1000 },
    features: ["jobs"],
  });
  expect(parseIntent(JSON.parse(JSON.stringify(intent)))).toEqual(intent);
  const batch = analyzeIntent(profile, catalog, intent.requirements, ["jobs"]);
  const interactive = analyzeIntent(
    profile,
    catalog,
    parseRequirements({}),
    [],
  );
  expect(batch.considerations).not.toEqual(interactive.considerations);
  expect(batch.recommendation.profile.quality).toBe(25);
  expect(() => parseRequirements({ concurrency: 0 })).toThrow(/Invalid/);
  expect(() => parseRequirements({ throughput: 123 })).toThrow(/Invalid/);
});
it("composes declarative policies and rejects conflicting pins or executable hooks", async () => {
  const catalog = await loadCatalog();
  const policy = parsePolicy({
    schemaVersion: 1,
    id: "team",
    minimumQuality: 90,
    preferredArchitecture: "modular",
    allowedAdapters: ["builtin"],
    allowedChannels: ["verified"],
  });
  const result = applyPolicies(DEFAULT_PROFILE, catalog, [policy]);
  expect(result.profile.quality).toBe(90);
  expect(result.profile.architecture).toBe("modular");
  expect(DEFAULT_PROFILE.quality).not.toBe(90);
  expect(result.reasons).toHaveLength(2);
  const direct = await setupPlan(DEFAULT_PROFILE, catalog, {
    policies: [policy],
  });
  expect(direct.profile.quality).toBe(90);
  expect(direct.profile.architecture).toBe("modular");
  expect(() => enforceAdapter("vite", [policy])).toThrow(/does not allow/);
  expect(() => enforceChannel("fresh", [policy])).toThrow(/does not allow/);
  expect(() => parsePolicy({ ...policy, postinstall: "touch unsafe" })).toThrow(
    /Invalid/,
  );
  expect(() =>
    applyPolicies(DEFAULT_PROFILE, catalog, [
      parsePolicy({
        schemaVersion: 1,
        id: "a",
        versions: { typescript: "5.9.3" },
      }),
      parsePolicy({
        schemaVersion: 1,
        id: "b",
        versions: { typescript: "6.0.2" },
      }),
    ]),
  ).toThrow(/disagree/);
});
it("scopes doctor to relevant read-only probes and reports unavailable services honestly", async () => {
  const root = await mkdtemp(join(tmpdir(), "pm-doctor-"));
  const catalog = await loadCatalog();
  const calls: string[] = [];
  const probe = async (name: string, args: string[]) => {
    calls.push([name, ...args].join(" "));
    return {
      code: name === "docker" && args[0] === "compose" ? 0 : null,
      output: "",
    };
  };
  const cli = await setupPlan(parseProfile({ app: "cli" }), catalog);
  await diagnose(cli, { output: root, probe });
  expect(calls).toEqual([]);
  const pg = await setupPlan(
    parseProfile({ app: "api", cloud: "managed" }),
    catalog,
  );
  const result = await diagnose(pg, { output: root, probe });
  expect(calls).toEqual([
    "docker compose version",
    "docker info --format {{.ServerVersion}}",
  ]);
  expect(result.checks.find((c) => c.name === "Docker daemon")?.status).toBe(
    "unavailable",
  );
  expect(result.nativeExecution).toBe("not performed");
  expect(
    (await diagnose(cli, { output: join(root, "missing"), probe })).ready,
  ).toBe(false);
});
it("makes frozen intent and layer identity part of the evidence scope", async () => {
  const catalog = await loadCatalog();
  const profile = parseProfile({ app: "static" });
  const a = await setupPlan(profile, catalog, {
    requirements: parseRequirements({}),
  });
  const b = await setupPlan(profile, catalog, {
    requirements: parseRequirements({ sharing: "shared" }),
  });
  expect(planScope(a).inputs).not.toBe(planScope(b).inputs);
  const renamed = await setupPlan(
    { ...profile, name: "another-app" },
    catalog,
    { requirements: parseRequirements({}) },
  );
  expect(planScope(a).inputs).toBe(planScope(renamed).inputs);
});
it("preserves Next upstream configuration and parses every emitted module", async () => {
  const fixture = await registryFixture();
  const snapshot = await resolveSnapshot(fixture.catalog, {
    cache: await mkdtemp(join(tmpdir(), "pm-next-transform-")),
    transport: fixture.transport,
    sdkTransport: async () => fixture.sdk.tarball,
    adapters: ["next"],
  });
  const plan = await setupPlan(DEFAULT_PROFILE, fixture.catalog, {
    adapter: "next",
    snapshot,
    requirements: parseRequirements({ rendering: "ssr" }),
  });
  const upstream = textSources({
    "package.json": JSON.stringify({
      name: "fixture",
      scripts: {},
      dependencies: {},
      devDependencies: {},
    }),
    "tsconfig.json":
      '{/* upstream JSONC */"compilerOptions":{"plugins":[{"name":"next"}],"paths":{"@/*":["./src/*"]}},"include":["next-env.d.ts"]}',
    "next.config.ts": "export default {poweredByHeader:false};",
    "src/app/layout.tsx": "export default function Layout(){return null;}",
  });
  const result = compose(plan, upstream);
  expect(result.files.get("next.config.ts")?.data.toString()).toContain(
    "poweredByHeader:false",
  );
  const config = JSON.parse(result.files.get("tsconfig.json")!.data.toString());
  expect(config.compilerOptions.plugins).toEqual([{ name: "next" }]);
  expect(config.compilerOptions.paths).toEqual({ "@/*": ["./src/*"] });
  assertSyntax(result.files);
});
it("materializes backend/auth/jobs/uploads contracts without pretending service execution", async () => {
  const catalog = await loadCatalog();
  const snapshot = bundledSnapshot(catalog);
  snapshot.extras = { "better-auth": "1.6.27", auth: "1.6.27" };
  snapshot.id = snapshotDigest(snapshot);
  const plan = await setupPlan(
    parseProfile({ app: "static", quality: 100 }),
    catalog,
    {
      snapshot,
      requirements: parseRequirements({ sharing: "shared" }),
      features: ["uploads", "jobs"],
    },
  );
  const result = compose(plan);
  assertSyntax(result.files);
  const pkg = JSON.parse(
    result.files.get("backend/package.json")!.data.toString(),
  );
  expect(pkg.dependencies.pg).toBe(catalog.versions.pg);
  expect(pkg.scripts["db:migrate"]).toContain("auth:migrate");
  expect(result.files.has("backend/tests/jobs.test.ts")).toBe(true);
  expect(result.files.has("backend/tests/auth.test.ts")).toBe(true);
  // Local service status without an owned state must fail before invoking Docker or creating state.
  const root = await mkdtemp(join(tmpdir(), "pm-service-source-"));
  const created = await publishArtifact(
    captureArtifact(plan, result.files),
    result.files,
    { output: root },
  );
  const phase = await runNode(
    "status",
    ["scripts/db.mjs", "status"],
    join(created, "backend"),
  );
  expect(phase.status).toBe("failed");
  expect(phase.output).toContain("No project-owned service");
  expect(
    await readFile(
      join(created, "backend/project-maker.services.json"),
      "utf8",
    ),
  ).toContain("local-services");
});
function assertSyntax(files: ReturnType<typeof textSources>): void {
  for (const [path, file] of files) {
    if (!/\.(?:[cm]?ts|tsx|mjs)$/.test(path)) continue;
    const source = ts.createSourceFile(
      path,
      file.data.toString(),
      ts.ScriptTarget.Latest,
      true,
      path.endsWith("tsx")
        ? ts.ScriptKind.TSX
        : path.endsWith("mjs")
          ? ts.ScriptKind.JS
          : ts.ScriptKind.TS,
    );
    const diagnostics = (
      source as unknown as { parseDiagnostics: ts.Diagnostic[] }
    ).parseDiagnostics;
    expect(
      diagnostics.map((d) =>
        ts.flattenDiagnosticMessageText(d.messageText, "\n"),
      ),
      path,
    ).toEqual([]);
  }
}
