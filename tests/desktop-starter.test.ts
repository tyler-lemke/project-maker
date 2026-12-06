import { describe, expect, it } from "vitest";
import { loadCatalog } from "../src/domain/catalog.js";
import { parseProfile } from "../src/domain/profile.js";
import { prepareStarter } from "../src/generator/generate.js";

const catalog = await loadCatalog();
const starter = (profile: Record<string, unknown> = {}) =>
  prepareStarter(
    parseProfile({ app: "desktop", name: "quiet-notes", ...profile }),
    catalog,
  );
const text = (files: Record<string, string>, path: string) => {
  const content = files[path];
  if (content === undefined) throw new Error(`Missing generated file ${path}`);
  return content;
};
const json = (files: Record<string, string>, path: string) =>
  JSON.parse(text(files, path)) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
/** Source outside `#[cfg(test)]` modules. */
const production = (source: string) => source.split("#[cfg(test)]")[0] ?? "";

describe("Rust desktop starter", () => {
  it("renders a workspace with a UI-free core, a Tauri shell and a thin typed frontend", () => {
    const { files } = starter();
    for (const path of [
      "Cargo.toml",
      "rust-toolchain.toml",
      "crates/core/Cargo.toml",
      "crates/core/src/lib.rs",
      "crates/core/src/tasks.rs",
      "crates/core/src/store.rs",
      "crates/core/src/clock.rs",
      "src-tauri/Cargo.toml",
      "src-tauri/build.rs",
      "src-tauri/tauri.conf.json",
      "src-tauri/capabilities/default.json",
      "src-tauri/src/main.rs",
      "index.html",
      "vite.config.ts",
      "src/main.ts",
      "src/api.ts",
      "shared/tasks.ts",
      "scripts/icons.ts",
      "scripts/make-icons.ts",
      "tests/api.test.ts",
      "tests/icons.test.ts",
      "docs/DESKTOP.md",
    ])
      expect(files[path], path).toBeTruthy();
    expect(files["server/main.ts"]).toBeUndefined();
    expect(files["wxt.config.ts"]).toBeUndefined();
  });
  it("pins the toolchain and crates and keeps the core free of Tauri and unsafe code", () => {
    const { files } = starter();
    const v = catalog.versions;
    expect(text(files, "rust-toolchain.toml")).toContain(
      `channel = "${v.rust}"`,
    );
    const workspace = text(files, "Cargo.toml");
    expect(workspace).toContain('members = ["crates/core", "src-tauri"]');
    expect(workspace).toContain('resolver = "2"');
    const core = text(files, "crates/core/Cargo.toml");
    expect(core).toContain('name = "quiet-notes-core"');
    expect(core).toContain(`serde = { version = "${v.serde}"`);
    expect(core).toContain(`serde_json = "${v.serdeJson}"`);
    expect(core).not.toMatch(/tauri/);
    expect(text(files, "crates/core/src/lib.rs")).toContain(
      "#![forbid(unsafe_code)]",
    );
    const shell = text(files, "src-tauri/Cargo.toml");
    expect(shell).toContain('name = "quiet-notes-desktop"');
    expect(shell).toContain(`tauri = { version = "=${v.tauri}"`);
    expect(shell).toContain(`tauri-build = { version = "=${v.tauriBuild}"`);
    expect(shell).toContain('quiet-notes-core = { path = "../crates/core" }');
    expect(text(files, "src-tauri/src/main.rs")).toContain(
      "use quiet_notes_core as tasks;",
    );
  });
  it("grants the window only the core permissions and a strict content security policy", () => {
    const { files } = starter();
    const capability = json(files, "src-tauri/capabilities/default.json");
    expect(capability.windows).toEqual(["main"]);
    expect(capability.permissions).toEqual(["core:default"]);
    const config = json(files, "src-tauri/tauri.conf.json");
    expect(config.identifier).toBe("com.example.quiet-notes");
    expect(config.productName).toBe("Quiet Notes");
    expect(config.build).toMatchObject({
      devUrl: "http://127.0.0.1:1420",
      frontendDist: "../dist",
      beforeBuildCommand: "npm run build:web",
    });
    const csp = config.app.security.csp as string;
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("connect-src ipc: http://ipc.localhost");
    expect(csp).not.toMatch(/unsafe-eval|unsafe-inline|\*/);
    expect(config.app.withGlobalTauri).toBe(false);
    expect(config.bundle.icon).toEqual(
      expect.arrayContaining(["icons/icon.ico", "icons/icon.icns"]),
    );
  });
  it("pins the Tauri JavaScript packages and wires Rust into the check", () => {
    const pkg = json(starter().files, "package.json");
    expect(pkg.dependencies["@tauri-apps/api"]).toBe(catalog.versions.tauriApi);
    expect(pkg.devDependencies["@tauri-apps/cli"]).toBe(
      catalog.versions.tauriCli,
    );
    expect(pkg.dependencies.react).toBeUndefined();
    const scripts = pkg.scripts as Record<string, string>;
    expect(scripts.dev).toBe("npm run icons && tauri dev");
    expect(scripts.build).toBe("npm run icons && tauri build --no-bundle");
    expect(scripts.bundle).toBe("npm run icons && tauri build");
    expect(scripts["dev:web"]).toBe("vite");
    expect(scripts["build:web"]).toBe("tsc --noEmit && vite build");
    expect(scripts["test:rust"]).toBe("cargo test -p quiet-notes-core");
    expect(scripts["check:frontend"]).toContain("npm run typecheck");
    expect(scripts["check:frontend"]).not.toContain("cargo");
    expect(scripts["check:rust"]).toContain("npm run test:rust");
    expect(scripts.check).toBe("npm run check:frontend && npm run check:rust");
  });
  it("scales the Rust tools with the quality slider", () => {
    const scripts = (quality: number) =>
      json(starter({ quality }).files, "package.json").scripts as Record<
        string,
        string
      >;
    const prototype = scripts(10);
    expect(prototype["lint:rust"]).toBeUndefined();
    expect(prototype["check:rust"]).toBe("npm run test:rust");
    const balanced = scripts(30);
    expect(balanced["lint:rust"]).toBe(
      "cargo clippy --workspace --all-targets -- -D warnings",
    );
    expect(balanced["format:rust"]).toBe("cargo fmt --all");
    expect(balanced["check:rust"]).toBe(
      "npm run test:rust && npm run lint:rust",
    );
    const production = scripts(60);
    expect(production["lint:rust"]).toContain(
      "cargo clippy --workspace -- -D warnings -D clippy::unwrap_used -D clippy::expect_used",
    );
    expect(production["audit:rust"]).toBeUndefined();
    const rigorous = scripts(90);
    expect(rigorous["test:rust"]).toBe("cargo test --workspace");
    expect(rigorous["audit:rust"]).toBe("cargo audit");
    expect(rigorous["check:rust"]).not.toContain("audit");
  });
  it("registers exactly the commands the frontend invokes", () => {
    const { files } = starter();
    const registered = [
      ...text(files, "src-tauri/src/main.rs").matchAll(
        /generate_handler!\[([^\]]*)\]/g,
      ),
    ]
      .flatMap((match) => (match[1] ?? "").split(","))
      .map((name) => name.trim())
      .filter(Boolean)
      .sort();
    const invoked = [
      ...text(files, "src/api.ts").matchAll(/"([a-z]+(?:_[a-z]+)+)"/g),
    ]
      .map((match) => match[1] ?? "")
      .sort();
    expect(registered.length).toBeGreaterThan(0);
    expect(invoked).toEqual(registered);
    for (const name of registered)
      expect(text(files, "src-tauri/src/main.rs")).toMatch(
        new RegExp(`#\\[tauri::command\\]\\s*fn ${name}\\(`),
      );
  });
  it("serializes the Rust task with the field names the TypeScript domain parses", () => {
    const { files } = starter();
    const rust = text(files, "crates/core/src/tasks.rs");
    expect(rust).toContain('#[serde(rename_all = "camelCase")]');
    for (const field of ["id", "title", "completed", "created_at"])
      expect(rust).toMatch(new RegExp(`pub ${field}: `));
    expect(text(files, "shared/tasks.ts")).toContain("createdAt: string");
  });
  it("keeps non-test Rust free of unwrap and expect so the strict lint tier holds", () => {
    const { files } = starter();
    for (const path of [
      "crates/core/src/lib.rs",
      "crates/core/src/tasks.rs",
      "crates/core/src/store.rs",
      "crates/core/src/clock.rs",
      "src-tauri/src/main.rs",
    ])
      expect(production(text(files, path)), path).not.toMatch(
        /\.unwrap\(\)|\.expect\(|panic!\(/,
      );
  });
  it("keeps vec! out of Rust test locals so Clippy's useless_vec stays quiet", () => {
    const rust = text(starter().files, "crates/core/src/tasks.rs");
    expect(rust).not.toMatch(/let \w+ = vec!\[/);
  });
  it("tests the Rust core: title rules, ordering, atomic persistence and corrupt data", () => {
    const { files } = starter();
    const tasks = text(files, "crates/core/src/tasks.rs");
    const store = text(files, "crates/core/src/store.rs");
    const clock = text(files, "crates/core/src/clock.rs");
    expect(tasks).toContain("#[cfg(test)]");
    expect(tasks).toMatch(/fn rejects_blank_and_oversized_titles/);
    expect(store).toMatch(/fn refuses_corrupt_data_without_overwriting_it/);
    expect(store).toContain("sync_all");
    expect(store).toContain("rename");
    expect(clock).toContain('"2001-09-09T01:46:40Z"');
    expect(clock).toContain('"2000-02-29T00:00:00Z"');
  });
  it("renders untrusted text without HTML injection", () => {
    const main = text(starter().files, "src/main.ts");
    expect(main).toContain("textContent");
    expect(main).not.toMatch(/innerHTML|insertAdjacentHTML|eval\(/);
    expect(text(starter().files, "src/main.ts")).toContain(
      "@tauri-apps/api/core",
    );
  });
  it("ignores build output and keeps lint tools away from generated folders", () => {
    const { files } = starter({ quality: 65 });
    expect(text(files, ".gitignore")).toMatch(/^target\/$/m);
    expect(text(files, ".gitignore")).toMatch(/src-tauri\/gen\//);
    expect(text(files, "eslint.config.js")).toMatch(/target\/\*\*/);
    expect(json(files, "tsconfig.json").include).toContain("scripts");
  });
  it("documents prerequisites, security, signing and what was not verified", () => {
    const guide = text(starter().files, "docs/DESKTOP.md");
    for (const topic of [
      "Prerequisites",
      "Layout",
      "Security",
      "Persistence",
      "Release",
      "Not included",
      "Cargo.lock",
    ])
      expect(guide).toContain(topic);
    expect(guide).toMatch(/did not compile/i);
    const readme = text(starter().files, "README.md");
    expect(readme).toMatch(/rustup|Rust toolchain/);
    expect(readme).toMatch(/npm run bundle/);
    expect(readme).not.toMatch(/Vite URL|Docker|ECS|Expo/);
  });
  it("records the desktop recipe in the completion manifest", () => {
    expect(json(starter().files, "project-maker.json").recipe).toBe(
      "desktop-tauri",
    );
  });
});
