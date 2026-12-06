import { describe, expect, it } from "vitest";
import { loadCatalog } from "../src/domain/catalog.js";
import { parseProfile } from "../src/domain/profile.js";
import { prepareStarter } from "../src/generator/generate.js";

const catalog = await loadCatalog();
const starter = (profile: Record<string, unknown> = {}) =>
  prepareStarter(
    parseProfile({ app: "extension", name: "tab-notes", ...profile }),
    catalog,
  );
const text = (files: Record<string, string>, path: string) => {
  const content = files[path];
  if (content === undefined) throw new Error(`Missing generated file ${path}`);
  return content;
};

describe("browser extension starter", () => {
  it("renders the WXT structure with thin entrypoints, schemas and a domain folder", () => {
    const { files } = starter();
    for (const path of [
      "wxt.config.ts",
      "entrypoints/background.ts",
      "entrypoints/popup/index.html",
      "entrypoints/popup/main.ts",
      "src/schemas/messages.ts",
      "src/background/handler.ts",
      "src/storage/tasks.ts",
      "shared/tasks.ts",
      "tests/messages.test.ts",
      "tests/handler.test.ts",
      "tests/storage.test.ts",
      "docs/EXTENSION.md",
    ])
      expect(files[path], path).toBeTruthy();
    expect(files["server/main.ts"]).toBeUndefined();
    expect(files["App.tsx"]).toBeUndefined();
  });
  it("requests the least privilege and a strict extension-page CSP", () => {
    const config = text(starter().files, "wxt.config.ts");
    expect(config).toContain('permissions: ["storage"]');
    expect(config).toContain("script-src 'self'; object-src 'self'");
    expect(config).not.toMatch(/host_permissions|<all_urls>|unsafe-eval/);
    expect(config).toContain('minimum_chrome_version: "120"');
  });
  it("declares Firefox data collection and Android support explicitly", () => {
    const config = text(starter().files, "wxt.config.ts");
    expect(config).toContain("data_collection_permissions");
    expect(config).toContain('required: ["none"]');
    expect(config).toContain("gecko_android");
    expect(config).toContain("tab-notes@example.com");
  });
  it("pins WXT, keeps bundled runtime libraries in dependencies and prepares types before checking", () => {
    const pkg = JSON.parse(text(starter().files, "package.json"));
    expect(pkg.devDependencies.wxt).toBe(catalog.versions.wxt);
    expect(pkg.dependencies.valibot).toBe(catalog.versions.valibot);
    expect(pkg.devDependencies.valibot).toBeUndefined();
    expect(pkg.dependencies.react).toBeUndefined();
    expect(pkg.scripts.dev).toBe("wxt");
    expect(pkg.scripts["dev:firefox"]).toBe("wxt -b firefox");
    expect(pkg.scripts.build).toBe("wxt build");
    expect(pkg.scripts["build:firefox"]).toBe("wxt build -b firefox");
    expect(pkg.scripts.zip).toBe("wxt zip");
    expect(pkg.scripts.typecheck).toBe("wxt prepare && tsc --noEmit");
    expect(pkg.scripts.postinstall).toBe("wxt prepare");
    expect(pkg.scripts.test).toBe("vitest run");
    expect(pkg.scripts.check).toContain("npm run typecheck");
  });
  it("validates every message at the trust boundary and ignores foreign senders", () => {
    const { files } = starter();
    const schemas = text(files, "src/schemas/messages.ts");
    expect(schemas).toContain('from "valibot"');
    expect(schemas).toContain("strictObject");
    const background = text(files, "entrypoints/background.ts");
    expect(background).toContain("browser.runtime.onMessage.addListener");
    expect(background).toContain("sender.id !== browser.runtime.id");
    expect(background).toContain("sendResponse");
    expect(text(files, "src/background/handler.ts")).toContain("parseMessage");
  });
  it("renders untrusted text without HTML injection", () => {
    const popup = text(starter().files, "entrypoints/popup/main.ts");
    expect(popup).toContain("textContent");
    expect(popup).not.toMatch(/innerHTML|insertAdjacentHTML|eval\(/);
  });
  it("tests the real handler, schemas and versioned storage with the WXT fake browser", () => {
    const { files } = starter();
    // These are the specifiers WXT 0.21 actually exports; "wxt/testing" does not exist.
    expect(text(files, "vitest.config.ts")).toContain(
      'import { WxtVitest } from "wxt/testing/vitest-plugin"',
    );
    expect(text(files, "tests/storage.test.ts")).toContain(
      'import { fakeBrowser } from "wxt/testing/fake-browser"',
    );
    expect(text(files, "tests/messages.test.ts")).toMatch(/javascript:|extra/);
  });
  it("extends the generated WXT tsconfig and ignores build output when linting", () => {
    const { files } = starter({ quality: 65 });
    const tsconfig = JSON.parse(text(files, "tsconfig.json"));
    expect(tsconfig.extends).toBe("./.wxt/tsconfig.json");
    expect(tsconfig.compilerOptions.strict).toBe(true);
    expect(text(files, "eslint.config.js")).toMatch(/\.output\/\*\*/);
    expect(text(files, ".gitignore")).toMatch(/\.output\//);
    expect(text(files, ".gitignore")).toMatch(/\.wxt\//);
  });
  it("scales tooling with the quality slider like every other starter", () => {
    const prototype = starter({ quality: 10 });
    expect(prototype.files["eslint.config.js"]).toBeUndefined();
    expect(prototype.files["scripts/check-boundaries.mjs"]).toBeUndefined();
    const rigorous = starter({ quality: 90 });
    expect(rigorous.files["scripts/check-boundaries.mjs"]).toBeTruthy();
    expect(
      JSON.parse(text(rigorous.files, "package.json")).scripts["test:coverage"],
    ).toContain("--coverage");
  });
  it("documents store release, permission review and the limits of the sample", () => {
    const guide = text(starter().files, "docs/EXTENSION.md");
    for (const topic of [
      "Permissions",
      "Service worker",
      "Firefox",
      "Release",
      "Not included",
    ])
      expect(guide).toContain(topic);
    const readme = text(starter().files, "README.md");
    expect(readme).toMatch(/chrome:\/\/extensions/);
    expect(readme).toMatch(/npm run zip/);
    expect(readme).not.toMatch(/Vite URL|Docker|ECS/);
  });
  it("records the extension recipe in the completion manifest", () => {
    const manifest = JSON.parse(text(starter().files, "project-maker.json"));
    expect(manifest.recipe).toBe("extension-wxt");
  });
});
