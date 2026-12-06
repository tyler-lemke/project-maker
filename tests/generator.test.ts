import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadCatalog } from "../src/domain/catalog.js";
import { digest } from "../src/domain/json.js";
import { parseProfile } from "../src/domain/profile.js";
import {
  generateStarter,
  installDependencies,
  prepareStarter,
} from "../src/generator/generate.js";
import { loadPack, validateFiles } from "../src/generator/pack.js";

const catalog = await loadCatalog();
const prepared = () =>
  prepareStarter(parseProfile({ name: "test-app", cloud: "local" }), catalog);
async function temporary(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "project-maker-test-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("safe generation", () => {
  it("a real npm installation failure preserves the completed starter", async () =>
    temporary(async (directory) => {
      const target = await generateStarter(prepared(), { output: directory });
      const metadata = await readFile(
        join(target, "project-maker.json"),
        "utf8",
      );
      const previousCache = process.env.npm_config_cache;
      const previousOffline = process.env.npm_config_offline;
      process.env.npm_config_cache = join(directory, "empty-npm-cache");
      process.env.npm_config_offline = "true";
      try {
        await expect(
          installDependencies(target, { silent: true }),
        ).rejects.toThrow(/Starter created.*npm install exited/);
        expect(await readFile(join(target, "project-maker.json"), "utf8")).toBe(
          metadata,
        );
        expect(await readFile(join(target, "package.json"), "utf8")).toContain(
          "test-app",
        );
      } finally {
        if (previousCache === undefined) delete process.env.npm_config_cache;
        else process.env.npm_config_cache = previousCache;
        if (previousOffline === undefined)
          delete process.env.npm_config_offline;
        else process.env.npm_config_offline = previousOffline;
      }
    }));
  it("revalidates prepared names before writing and snapshots mutable input", async () =>
    temporary(async (dir) => {
      const starter = prepared();
      starter.recommendation.profile.name = "../escape";
      await expect(generateStarter(starter, { output: dir })).rejects.toThrow();
      expect(await readdir(dir)).toEqual([]);
      starter.recommendation.profile.name = "test-app";
      starter.files["brand.txt"] = "ready";
      const target = await generateStarter(starter, {
        output: dir,
        afterWrite: () => {
          starter.files["brand.txt"] = "changed";
        },
      });
      expect(await readFile(join(target, "brand.txt"), "utf8")).toBe("ready");
      const metadata = JSON.parse(
        await readFile(join(target, "project-maker.json"), "utf8"),
      );
      expect(
        metadata.files.find(
          (file: { path: string }) => file.path === "brand.txt",
        ).sha256,
      ).toBe(digest("ready"));
    }));
  it("writes valid metadata last and hashes real final files", async () =>
    temporary(async (dir) => {
      const order: string[] = [];
      const target = await generateStarter(prepared(), {
        output: dir,
        afterWrite: (path) => {
          order.push(path);
        },
      });
      expect(order.at(-1)).toBe("project-maker.json");
      const metadata = JSON.parse(
        await readFile(join(target, "project-maker.json"), "utf8"),
      ) as { files: { path: string; sha256: string }[] };
      for (const file of metadata.files)
        expect(digest(await readFile(join(target, file.path), "utf8"))).toBe(
          file.sha256,
        );
      expect(
        metadata.files.some((file) => file.path === "project-maker.json"),
      ).toBe(false);
    }));
  it("has exactly one winner when generators race and never overwrites", async () =>
    temporary(async (dir) => {
      const results = await Promise.allSettled([
        generateStarter(prepared(), { output: dir }),
        generateStarter(prepared(), { output: dir }),
      ]);
      expect(
        results.filter((result) => result.status === "fulfilled"),
      ).toHaveLength(1);
      expect(
        results.filter((result) => result.status === "rejected"),
      ).toHaveLength(1);
      const before = await readFile(join(dir, "test-app/package.json"), "utf8");
      await expect(
        generateStarter(prepared(), { output: dir }),
      ).rejects.toThrow(/already exists/);
      expect(await readFile(join(dir, "test-app/package.json"), "utf8")).toBe(
        before,
      );
    }));
  it("preserves a symlink destination", async () =>
    temporary(async (dir) => {
      await symlink(dir, join(dir, "test-app"));
      await expect(
        generateStarter(prepared(), { output: dir }),
      ).rejects.toThrow(/already exists/);
    }));
  it("cleans owned files after a real write failure and preserves foreign files", async () =>
    temporary(async (dir) => {
      await expect(
        generateStarter(prepared(), {
          output: dir,
          afterWrite: async (_path, target) => {
            await writeFile(join(target, "foreign.txt"), "keep");
            throw new Error("Injected failure");
          },
        }),
      ).rejects.toThrow(/preserved/);
      expect(await readdir(join(dir, "test-app"))).toEqual(["foreign.txt"]);
      expect(await readFile(join(dir, "test-app/foreign.txt"), "utf8")).toBe(
        "keep",
      );
    }));
  it("cleans up an aborted generation and a failure during manifest completion", async () =>
    temporary(async (dir) => {
      const abort = new AbortController();
      await expect(
        generateStarter(prepared(), {
          output: dir,
          signal: abort.signal,
          afterWrite: () => abort.abort(),
        }),
      ).rejects.toThrow(/cancelled/);
      expect(await readdir(dir)).toEqual([]);
      await expect(
        generateStarter(prepared(), {
          output: dir,
          afterWrite: async (path, target) => {
            if (path === "project-maker.json") {
              await writeFile(join(target, path), "{");
              throw new Error("Interrupted manifest");
            }
          },
        }),
      ).rejects.toThrow(/Interrupted/);
      expect(await readdir(dir)).toEqual([]);
    }));
  it.each([
    "../outside",
    "/absolute",
    "src/../outside",
    "src\\bad",
    "CON.txt",
    ".git/config",
    "a:b",
    "trailing.",
  ])("rejects unsafe file %s", (path) =>
    expect(() => validateFiles({ [path]: "x" })).toThrow(),
  );
  it("rejects case collisions and file-directory conflicts", () => {
    expect(() => validateFiles({ src: "x", "src/index.ts": "y" })).toThrow();
    expect(() => validateFiles({ "App.ts": "x", "app.ts": "y" })).toThrow();
    expect(() => validateFiles({ "project-maker.JSON": "x" })).toThrow();
  });
});

describe("real recipe and tooling output", () => {
  it.each(["web", "api", "static", "mobile", "cli", "extension"] as const)(
    "renders a complete %s starter",
    (app) => {
      const starter = prepareStarter(parseProfile({ app }), catalog);
      const pkg = JSON.parse(starter.files["package.json"] ?? "{}");
      expect(pkg.scripts.build).toBeTruthy();
      expect(pkg.scripts.test).toBe("vitest run");
      expect(starter.files["README.md"]).toBeTruthy();
      expect(starter.files["shared/tasks.ts"]).toBeTruthy();
    },
  );
  it("changes layout and scripts for service ownership", () => {
    const starter = prepareStarter(
      parseProfile({ architecture: "microservices" }),
      catalog,
    );
    expect(starter.files["services/tasks/main.ts"]).toBeTruthy();
    expect(starter.files["services/activity/main.ts"]).toBeTruthy();
    expect(starter.files["server/gateway.ts"]).toBeTruthy();
    expect(starter.files["server/main.ts"]).toBeUndefined();
  });
  it("adds and removes actual linter dependencies and coverage scripts", () => {
    const low = prepareStarter(parseProfile({ quality: 0 }), catalog);
    const high = prepareStarter(parseProfile({ quality: 100 }), catalog);
    expect(
      JSON.parse(low.files["package.json"] ?? "{}").devDependencies.eslint,
    ).toBeUndefined();
    expect(
      JSON.parse(high.files["package.json"] ?? "{}").scripts["test:coverage"],
    ).toContain("--coverage");
    expect(high.files["scripts/check-boundaries.mjs"]).toBeTruthy();
  });
  it("expands pack tokens, verifies applicability and includes overlay hashes", async () =>
    temporary(async (dir) => {
      const packFile = join(dir, "pack.json");
      await writeFile(
        packFile,
        JSON.stringify({
          schemaVersion: 1,
          recipe: "web-thin",
          files: [
            {
              path: "brand.txt",
              content: "{{projectTitle}} / {{projectName}}",
            },
            { path: "__proto__", content: "A regular filename." },
          ],
        }),
      );
      const pack = await loadPack(packFile);
      const starter = prepareStarter(
        parseProfile({ name: "small-idea" }),
        catalog,
        pack,
      );
      expect(starter.files["brand.txt"]).toBe("Small Idea / small-idea");
      const target = await generateStarter(starter, { output: dir });
      expect(await readFile(join(target, "__proto__"), "utf8")).toBe(
        "A regular filename.",
      );
      expect(
        starter.manifest.find((file) => file.path === "brand.txt")?.sha256,
      ).toBe(digest("Small Idea / small-idea"));
      expect(() =>
        prepareStarter(parseProfile({ app: "api" }), catalog, pack),
      ).toThrow(/does not match/);
    }));
});
