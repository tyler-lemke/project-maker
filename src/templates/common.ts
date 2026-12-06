import { titleOf } from "../domain/profile.js";
import type { TemplateContext, FileMap } from "./types.js";
import { jsonFile } from "./types.js";

export const taskDomain = `export interface Task { id: string; title: string; completed: boolean; createdAt: string }

export function normalizeTitle(value: unknown): string {
  if (typeof value !== "string") throw new Error("Title must be text.");
  const title = value.trim();
  if (!title || title.length > 200) throw new Error("Use a title between 1 and 200 characters.");
  return title;
}

export function createTask(title: unknown, id: string, now: string): Task {
  return { id, title: normalizeTitle(title), completed: false, createdAt: now };
}

export function updateTask(task: Task, completed: unknown): Task {
  if (typeof completed !== "boolean") throw new Error("Completed must be a boolean.");
  return { ...task, completed };
}

export function parseTasks(value: unknown): Task[] {
  if (!Array.isArray(value) || value.some((t) => typeof t !== "object" || t === null ||
    typeof t.id !== "string" || typeof t.title !== "string" || typeof t.completed !== "boolean" ||
    typeof t.createdAt !== "string")) throw new Error("Saved tasks are invalid. Inspect your data before retrying.");
  return value as Task[];
}
`;

export const domainTests = `import { describe, expect, it } from "vitest";
import { createTask, normalizeTitle, parseTasks, updateTask } from "../shared/tasks.js";

describe("task behavior", () => {
  it("creates a trimmed, incomplete task", () => {
    expect(createTask("  Ship something  ", "task-1", "2026-01-01")).toEqual({ id: "task-1", title: "Ship something", completed: false, createdAt: "2026-01-01" });
  });
  it("validates title boundaries and types", () => {
    expect(normalizeTitle("x".repeat(200))).toHaveLength(200);
    for (const title of ["", "  ", "x".repeat(201), null, 42]) expect(() => normalizeTitle(title)).toThrow();
  });
  it("changes completion without mutating the original", () => {
    const task = createTask("Build", "1", "today");
    expect(updateTask(task, true).completed).toBe(true);
    expect(task.completed).toBe(false);
    expect(() => updateTask(task, "yes")).toThrow();
  });
  it("rejects corrupt persisted data", () => {
    expect(parseTasks([])).toEqual([]);
    expect(parseTasks([createTask("Keep", "1", "today")])).toHaveLength(1);
    for (const data of [null, {}, [null], [{ id: 1 }], [{id:"a",title:42,completed:false,createdAt:"today"}], [{id:"a",title:"b",completed:"yes",createdAt:"today"}], [{id:"a",title:"b",completed:true,createdAt:42}]]) expect(() => parseTasks(data)).toThrow();
  });
});
`;

export function packageFile(
  ctx: TemplateContext,
  dependencies: Record<string, string>,
  scripts: Record<string, string>,
  extra: Record<string, unknown> = {},
): string {
  const v = ctx.catalog.versions;
  const tier = ctx.recommendation.qualityTier;
  const devDependencies: Record<string, string> = {
    typescript: v.typescript,
    tsx: v.tsx,
    vitest: v.vitest,
    vite: v.vite,
    "@types/node": v.nodeTypes,
  };
  const toolingScripts: Record<string, string> = {
    typecheck: "tsc --noEmit",
    test: "vitest run",
  };
  if (tier !== "prototype") {
    Object.assign(devDependencies, {
      eslint: v.eslint,
      "@eslint/js": v.eslintJs,
      "typescript-eslint": v.typescriptEslint,
      prettier: v.prettier,
    });
    Object.assign(toolingScripts, {
      lint: "eslint .",
      format: "prettier --write .",
    });
  }
  if (tier === "rigorous") {
    devDependencies["@vitest/coverage-v8"] = v.coverage;
    Object.assign(toolingScripts, {
      "test:coverage": "vitest run --coverage",
      "check:boundaries": "node scripts/check-boundaries.mjs",
    });
  }
  const checks = [
    "npm run typecheck",
    ...(tier !== "prototype" ? ["npm run lint"] : []),
    "npm test",
    ...(tier === "rigorous"
      ? ["npm run test:coverage", "npm run check:boundaries"]
      : []),
  ];
  const extras = { ...extra };
  const extraDev = extras.devDependencies as Record<string, string> | undefined;
  delete extras.devDependencies;
  // Applications with a second toolchain (Rust) append their checks after the TypeScript ones.
  const extraChecks = (extras.checks as string[] | undefined) ?? [];
  delete extras.checks;
  const splitChecks =
    extraChecks.length > 0
      ? {
          "check:frontend": checks.join(" && "),
          check: ["npm run check:frontend", ...extraChecks].join(" && "),
        }
      : { check: checks.join(" && ") };
  return jsonFile({
    name: ctx.recommendation.profile.name,
    version: "0.1.0",
    private: true,
    type: "module",
    engines: { node: ">=24.0.0" },
    scripts: { ...toolingScripts, ...scripts, ...splitChecks },
    dependencies,
    devDependencies: { ...devDependencies, ...extraDev },
    ...extras,
  });
}

/** Generated or vendored output that linting must skip. */
function ignoredPaths(app: string): string[] {
  const base = [
    "dist/**",
    "node_modules/**",
    ".expo/**",
    "coverage/**",
    "backend/**",
    ".next/**",
  ];
  if (app === "extension") return [...base, ".output/**", ".wxt/**"];
  if (app === "desktop") return [...base, "target/**", "src-tauri/gen/**"];
  return base;
}

export function commonFiles(ctx: TemplateContext): FileMap {
  const { recommendation: rec } = ctx;
  const tier = rec.qualityTier;
  const files: FileMap = {
    "shared/tasks.ts": taskDomain,
    "tests/tasks.test.ts": domainTests,
    ".gitignore":
      "node_modules/\ndist/\n.expo/\ncoverage/\ndata/\n.env\n*.db*\n.DS_Store\n",
    ".editorconfig":
      "root = true\n[*]\ncharset = utf-8\nindent_style = space\nindent_size = 2\nend_of_line = lf\ninsert_final_newline = true\n",
    "vitest.config.ts": `import { defineConfig } from "vitest/config";
export default defineConfig({ test: { include: ["tests/**/*.test.ts"], coverage: { provider: "v8", include: ["shared/tasks.ts"], thresholds: { statements: 95, branches: 90, functions: 100, lines: 95 } } } });
`,
    "tsconfig.json": jsonFile({
      compilerOptions: {
        target: "ES2023",
        lib: ["ES2023", "DOM", "DOM.Iterable"],
        module: "NodeNext",
        moduleResolution: "NodeNext",
        jsx: "react-jsx",
        strict: true,
        noUncheckedIndexedAccess: true,
        esModuleInterop: true,
        skipLibCheck: true,
        resolveJsonModule: true,
        noEmit: true,
        types: ["node", "vitest/globals"],
      },
      include: [
        "shared",
        "server",
        "services",
        "src",
        "tests",
        "App.tsx",
        "index.ts",
        "vite.config.ts",
        "vitest.config.ts",
      ],
    }),
    "docs/ARCHITECTURE.md": `# ${titleOf(rec.profile.name)}\n\nRecipe: **${rec.recipe}**. Catalog: **${rec.catalog.id}**, revision ${rec.catalog.revision}.\n\n${rec.decisions.map((d) => `## ${d.category}\n\n${d.value}: ${d.reason}\n\nDocumentation: ${d.source}\n`).join("\n")}\n## Tooling\n\n${rec.qualityTier}: ${rec.tooling.join(", ")}.\n\n## Evolution\n\n${rec.considerations.map((note) => `- ${note}`).join("\n")}\n\nScale inputs express intent. The demo has no claimed capacity benchmark. Preserve domain boundaries, measure representative workloads, and replace the repository before changing persistence.\n`,
  };
  if (tier !== "prototype") {
    files["eslint.config.js"] = `import js from "@eslint/js";
import ts from "typescript-eslint";
export default ts.config(
  { ignores: ${JSON.stringify(ignoredPaths(rec.profile.app))} },
  js.configs.recommended,
  ...ts.configs.${tier === "balanced" ? "recommended" : "strict"},
  { languageOptions: { parserOptions: { tsconfigRootDir: import.meta.dirname } } },
  { files: ["**/*.mjs", "**/*.js"], languageOptions: { globals: { console: "readonly", process: "readonly", Buffer: "readonly", setTimeout: "readonly", clearTimeout: "readonly", URL: "readonly" } } },
  { rules: { "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }] } },
);
`;
    files[".prettierignore"] = `node_modules\ndist\ncoverage\n.expo\n${
      rec.profile.app === "extension"
        ? ".output\n.wxt\n"
        : rec.profile.app === "desktop"
          ? "target\nsrc-tauri/gen\n"
          : ""
    }package-lock.json\nproject-maker.json\n`;
  }
  if (tier === "rigorous") {
    files["scripts/check-boundaries.mjs"] =
      `import { readdir, readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import ts from "typescript";
const root = resolve("shared");
function check(specifier, file) {
  if (!specifier || !ts.isStringLiteralLike(specifier)) throw new Error("Computed domain import: " + file);
  const name = specifier.text;
  const destination = relative(root, resolve(dirname(file), name));
  if ((!name.startsWith("./") && !name.startsWith("../")) || destination === ".." || destination.startsWith(".." + sep) || isAbsolute(destination))
    throw new Error("Domain boundary violation: " + file + " → " + name);
}
async function walk(path) {
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const file = join(path, entry.name);
    if (entry.isDirectory()) await walk(file);
    else if (/\\.[cm]?[jt]sx?$/.test(file)) {
      const source = await readFile(file, "utf8");
      const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
      function visit(node) {
        if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
          if (node.moduleSpecifier) check(node.moduleSpecifier, file);
        } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
          check(node.moduleReference.expression, file);
        } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
          check(node.arguments[0], file);
        }
        ts.forEachChild(node, visit);
      }
      visit(tree);
    }
  }
}
await walk(root);
console.log("Domain boundaries checked.");
`;
  }
  return files;
}
