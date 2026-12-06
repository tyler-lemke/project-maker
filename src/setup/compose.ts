import { z } from "zod";
import { ProjectError } from "../domain/errors.js";
import { applyPack, validatePaths } from "../generator/pack.js";
import { renderStarter } from "../templates/index.js";
import { jsonFile } from "../templates/types.js";
import { artifactLimits, type SetupPlan } from "./contracts.js";
import { LAYER_VERSION } from "./registry.js";
import { handoffFiles } from "../templates/handoff.js";
import { applyFeatureLayers } from "../templates/features.js";
import { nextLayer } from "../templates/next.js";
import { planRecommendation } from "./planner.js";

export interface SourceFile {
  data: Buffer;
  executable: boolean;
}
export type Sources = Map<string, SourceFile>;
export interface FileOwnership {
  path: string;
  owner: string;
  replaces?: string;
}
export interface Composition {
  files: Sources;
  ownership: FileOwnership[];
}
const packageSchema = z
  .object({
    name: z.string(),
    scripts: z.record(z.string(), z.string()).default({}),
    dependencies: z.record(z.string(), z.string()).default({}),
    devDependencies: z.record(z.string(), z.string()).default({}),
    optionalDependencies: z.record(z.string(), z.string()).optional(),
  })
  .passthrough();
function objectFile(files: Sources, path: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(
      files.get(path)?.data.toString("utf8") ?? "",
    );
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error();
    return value as Record<string, unknown>;
  } catch {
    throw new ProjectError(
      "UPSTREAM_CONTRACT",
      `Upstream setup must provide a valid ${path}.`,
      1,
    );
  }
}
export function textSources(files: Record<string, string>): Sources {
  return new Map(
    Object.entries(files).map(([path, data]) => [
      path,
      { data: Buffer.from(data), executable: false },
    ]),
  );
}
/** Supported transforms live here; packs remain literal final overlays. */
export function compose(
  plan: SetupPlan,
  upstream: Sources = new Map(),
): Composition {
  for (const layer of plan.layers)
    if (layer.version !== LAYER_VERSION)
      throw new ProjectError(
        "UNSUPPORTED_LAYER",
        `Layer ${layer.id}@${layer.version} is unavailable. Replay a materialized artifact instead.`,
      );
  const rec = planRecommendation(plan);
  if (rec.recipe !== plan.recipe && plan.adapter !== "next")
    throw new ProjectError(
      "RECIPE_MISMATCH",
      "Plan recipe does not match its frozen recommendation.",
    );
  const own = renderStarter({
    recommendation: rec,
    catalog: plan.snapshot.catalog,
  });
  const files: Sources = new Map(
    [...upstream].map(([path, file]) => [
      path,
      { data: Buffer.from(file.data), executable: file.executable },
    ]),
  );
  const owners = new Map<string, FileOwnership>(
    [...files.keys()].map((path) => [
      path,
      { path, owner: `upstream:${plan.adapter}` },
    ]),
  );
  const set = (path: string, content: string, owner: string) => {
    const previous = owners.get(path)?.owner;
    files.set(path, { data: Buffer.from(content), executable: false });
    owners.set(path, {
      path,
      owner,
      ...(previous ? { replaces: previous } : {}),
    });
  };
  let merged = { ...own };
  if (plan.adapter === "vite" || plan.adapter === "expo") {
    const pkg = packageSchema.safeParse(objectFile(files, "package.json"));
    if (!pkg.success)
      throw new ProjectError(
        "UPSTREAM_CONTRACT",
        "Unsupported upstream package structure.",
        1,
      );
    const ours = packageSchema.parse(JSON.parse(own["package.json"]!));
    for (const name of [
      "eslint",
      "@eslint/js",
      "typescript-eslint",
      "prettier",
      "eslint-plugin-react-hooks",
      "eslint-plugin-react-refresh",
      "globals",
      "oxlint",
    ])
      delete pkg.data.devDependencies[name];
    delete pkg.data.scripts.lint;
    merged["package.json"] = jsonFile({
      ...pkg.data,
      ...ours,
      scripts: { ...pkg.data.scripts, ...ours.scripts },
      dependencies: { ...pkg.data.dependencies, ...ours.dependencies },
      devDependencies: { ...pkg.data.devDependencies, ...ours.devDependencies },
    });
    if (plan.adapter === "vite") {
      const upstreamConfig = files.get("vite.config.ts");
      if (
        !upstreamConfig ||
        !upstreamConfig.data
          .toString("utf8")
          .includes("export default defineConfig({")
      )
        throw new ProjectError(
          "UPSTREAM_CONTRACT",
          "Vite config has changed beyond the reviewed transform.",
          1,
        );
      set(
        "vite.upstream.config.ts",
        upstreamConfig.data.toString("utf8"),
        "upstream:vite",
      );
      merged["vite.config.ts"] =
        `import { mergeConfig } from "vite";\nimport upstream from "./vite.upstream.config.js";\nexport default mergeConfig(upstream, { build: { outDir: "dist/web" }, server: { host: "127.0.0.1"${plan.profile.app === "web" ? ', proxy: { "/api": "http://127.0.0.1:3001" }' : ""} } });\n`;
      files.delete(".oxlintrc.json");
      owners.delete(".oxlintrc.json");
      for (const path of [
        "tsconfig.json",
        "tsconfig.app.json",
        "tsconfig.node.json",
      ])
        if (!files.has(path))
          throw new ProjectError(
            "UPSTREAM_CONTRACT",
            `Supported Vite template must include ${path}.`,
            1,
          );
      delete merged["tsconfig.json"];
      // Retain Vite's reference/config structure; check our added layers separately.
      merged["tsconfig.project.json"] = jsonFile({
        extends: "./tsconfig.app.json",
        compilerOptions: {
          target: "ES2023",
          lib: ["ES2023", "DOM", "DOM.Iterable"],
          module: "ESNext",
          moduleResolution: "Bundler",
          strict: true,
          noUncheckedIndexedAccess: true,
          noEmit: true,
          types: ["node", "vite/client"],
          allowImportingTsExtensions: true,
          erasableSyntaxOnly: false,
        },
        include: [
          "src",
          "shared",
          "server",
          "services",
          "tests",
          "vite.config.ts",
          "vitest.config.ts",
        ],
      });
      const packageObject = packageSchema.parse(
        JSON.parse(merged["package.json"]!),
      );
      packageObject.scripts.typecheck = "tsc --noEmit -p tsconfig.project.json";
      if (plan.profile.app === "static")
        packageObject.scripts.build =
          "tsc --noEmit -p tsconfig.project.json && vite build";
      merged["package.json"] = jsonFile(packageObject);
    } else {
      const config = objectFile(files, "tsconfig.json");
      if (config.extends !== "expo/tsconfig.base")
        throw new ProjectError(
          "UPSTREAM_CONTRACT",
          "Expo must retain its supported tsconfig.base extension.",
          1,
        );
      const oursConfig = JSON.parse(own["tsconfig.json"]!) as Record<
        string,
        unknown
      >;
      merged["tsconfig.json"] = jsonFile({
        ...config,
        ...oursConfig,
        compilerOptions: {
          ...((config.compilerOptions as object) ?? {}),
          ...(oursConfig.compilerOptions as object),
        },
      });
      const app = objectFile(files, "app.json");
      const ourApp = JSON.parse(own["app.json"]!) as { expo: object };
      merged["app.json"] = jsonFile({
        ...app,
        expo: { ...((app.expo as object) ?? {}), ...ourApp.expo },
      });
    }
  } else if (plan.adapter === "next") {
    if (!files.has("src/app/layout.tsx") || !files.has("next.config.ts"))
      throw new ProjectError(
        "UPSTREAM_CONTRACT",
        "Supported Next.js source layout/configuration is missing.",
        1,
      );
    merged = nextLayer(
      merged,
      files.get("package.json")!.data.toString("utf8"),
      files.get("tsconfig.json")!.data.toString("utf8"),
      plan,
    );
    for (const path of [...files.keys()])
      if (
        path.startsWith("src/app/") &&
        /(?:page\.module\.css|globals\.css|page\.tsx|layout\.tsx)$/.test(path)
      ) {
        files.delete(path);
        owners.delete(path);
      }
  } else if (plan.adapter !== "builtin")
    throw new ProjectError(
      "UNSUPPORTED_ADAPTER",
      "This adapter has no reviewed composition transform.",
    );
  const beforeFeatures = { ...merged };
  merged = applyFeatureLayers(merged, plan);
  const featureOwned = new Set(
    Object.keys(merged).filter((path) => beforeFeatures[path] !== merged[path]),
  );
  Object.assign(merged, handoffFiles(plan, merged));
  for (const [path, content] of Object.entries(merged))
    set(
      path,
      content,
      featureOwned.has(path)
        ? "feature-composition"
        : path.startsWith("docs/DEPLOYMENT") ||
            path.startsWith("docs/MAINTAINER")
          ? "handoff"
          : path === "package.json" ||
              path.startsWith("tsconfig") ||
              path.includes("eslint") ||
              path.includes("vitest") ||
              path.startsWith("scripts/check")
            ? "quality"
            : "domain-topology",
    );
  if (plan.pack) {
    // Binary assets stay byte-for-byte intact. applyPack only renders pack-owned files.
    const overlay = applyPack({}, plan.pack, rec);
    for (const [path, content] of Object.entries(overlay))
      set(path, content, "literal-pack");
  }
  validatePaths([...files.keys()], false, artifactLimits.files);
  if (
    [...files.values()].some((f) => f.data.length > artifactLimits.fileBytes) ||
    [...files.values()].reduce((n, f) => n + f.data.length, 0) >
      artifactLimits.totalBytes
  )
    throw new ProjectError(
      "ARTIFACT_TOO_LARGE",
      "Composed source exceeds artifact size limits.",
    );
  return {
    files,
    ownership: [...owners.values()].sort((a, b) =>
      a.path.localeCompare(b.path),
    ),
  };
}
