import { spawn, spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { loadCatalog } from "../src/domain/catalog.js";
import { parseProfile, type Profile } from "../src/domain/profile.js";
import { generateStarter, prepareStarter } from "../src/generator/generate.js";

const args = process.argv.slice(2);
const cacheIndex = args.indexOf("--cache");
const cache = cacheIndex >= 0 ? args[cacheIndex + 1] : undefined;
const onlyIndex = args.indexOf("--only");
const only = onlyIndex >= 0 ? args[onlyIndex + 1] : undefined;
const offline = args.includes("--offline");
const output = resolve(".verification");
await mkdir(output, { recursive: true });
const catalog = await loadCatalog();
const cases: { id: string; profile: Partial<Profile> }[] = [
  {
    id: "web-weekend",
    profile: {
      app: "web",
      quality: 15,
      lifetimeMonths: 0.25,
      dataGB: 0.1,
      cloud: "local",
    },
  },
  {
    id: "web-modular",
    profile: { app: "web", quality: 65, lifetimeMonths: 36 },
  },
  {
    id: "web-services",
    profile: { app: "web", quality: 65, architecture: "microservices" },
  },
  {
    id: "api-thin",
    profile: { app: "api", quality: 25, lifetimeMonths: 1, cloud: "local" },
  },
  {
    id: "api-thin-postgres",
    profile: { app: "api", quality: 65, architecture: "thin" },
  },
  {
    id: "api-modular",
    profile: {
      app: "api",
      quality: 65,
      architecture: "modular",
      lifetimeMonths: 1,
      cloud: "local",
    },
  },
  {
    id: "api-services",
    profile: {
      app: "api",
      quality: 90,
      architecture: "microservices",
      cloud: "local",
      lifetimeMonths: 1,
      dataGB: 0.1,
    },
  },
  { id: "static-rigorous", profile: { app: "static", quality: 90 } },
  { id: "mobile-expo", profile: { app: "mobile", quality: 65 } },
  { id: "cli-rigorous", profile: { app: "cli", quality: 90 } },
  { id: "extension-rigorous", profile: { app: "extension", quality: 90 } },
  { id: "desktop-rigorous", profile: { app: "desktop", quality: 90 } },
];
interface Result {
  id: string;
  directory: string;
  recipe: string;
  storage: string;
  generated: string;
  installed?: string;
  typechecked?: string;
  tested?: string;
  built?: string;
  runtime?: string;
  /** The Rust toolchain stage. Never "passed" unless cargo actually ran. */
  rust?: string;
  details?: string;
}
const results: Result[] = only
  ? await readFile(join(output, "results.json"), "utf8")
      .then((text) => JSON.parse(text) as Result[])
      .catch(() => [])
  : [];
if (onlyIndex >= 0 && !cases.some((item) => item.id === only))
  throw new Error(
    "--only requires one of: " + cases.map((item) => item.id).join(", "),
  );
async function command(
  args: string[],
  cwd: string,
  timeout = 180_000,
): Promise<string> {
  return new Promise((done, reject) => {
    const child = spawn(
      process.platform === "win32" ? "npm.cmd" : "npm",
      args,
      {
        cwd,
        env: {
          ...process.env,
          CI: "1",
          EXPO_NO_TELEMETRY: "1",
          NODE_ENV: "test",
          ...(cache ? { npm_config_cache: cache } : {}),
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let text = "";
    child.stdout.on("data", (data: Buffer) => {
      text += data.toString();
    });
    child.stderr.on("data", (data: Buffer) => {
      text += data.toString();
    });
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error("Timed out: npm " + args.join(" ")));
    }, timeout);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (code === 0) done(text);
      else reject(new Error(text));
    });
  });
}
async function persist() {
  await writeFile(
    join(output, "results.json"),
    JSON.stringify(results, null, 2) + "\n",
  );
}
for (const example of cases.filter((item) => !only || item.id === only)) {
  const name = example.id + "-" + Date.now().toString(36);
  const prepared = prepareStarter(
    parseProfile({ ...example.profile, name }),
    catalog,
  );
  const directory = await generateStarter(prepared, { output });
  const result: Result = {
    id: example.id,
    directory,
    recipe: prepared.recommendation.recipe,
    storage: prepared.recommendation.storage,
    generated: "passed",
  };
  const previousIndex = results.findIndex((entry) => entry.id === result.id);
  if (previousIndex < 0) results.push(result);
  else results.splice(previousIndex, 1, result);
  try {
    console.log(`[${example.id}] install`);
    await command(
      ["install", "--no-audit", "--no-fund", ...(offline ? ["--offline"] : [])],
      directory,
    );
    result.installed = "passed";
    const desktop = example.profile.app === "desktop";
    // A desktop project's "check" and "build" need Rust; the TypeScript half runs here and Rust is reported separately.
    for (const [script, key] of [
      ["typecheck", "typechecked"],
      [desktop ? "check:frontend" : "check", "tested"],
      [desktop ? "build:web" : "build", "built"],
    ] as const) {
      console.log(`[${example.id}] ${script}`);
      const log = await command(["run", script], directory);
      await writeFile(join(directory, script + ".log"), log);
      result[key] = "passed";
    }
    if (desktop) {
      const cargo = spawnSync("cargo", ["--version"], { encoding: "utf8" });
      if (cargo.status === 0) {
        console.log(`[${example.id}] check:rust`);
        const log = await command(["run", "check:rust"], directory, 3_600_000);
        await writeFile(join(directory, "check-rust.log"), log);
        result.rust = "passed";
      } else
        result.rust =
          "unavailable: cargo not found on this host; the Rust core tests, Clippy and the Tauri shell were not compiled";
    }
    result.runtime =
      example.profile.app === "desktop"
        ? "frontend checks, icon generator tests and web build passed; Rust compilation, the Tauri window and installers are recorded in the rust field"
        : example.profile.app === "extension"
          ? "fake-browser unit tests and WXT build passed; loading in a real browser and Firefox runtime unverified"
          : example.profile.app === "mobile"
            ? "web export passed; native-device and browser persistence runtime unverified"
            : prepared.recommendation.storage === "postgres"
              ? "real SQLite persistence and HTTP injection passed; live PostgreSQL, TCP and browser runtime unverified"
              : example.profile.app === "cli"
                ? "real file-store tests passed; executable subprocess smoke available in verify:package"
                : example.profile.app === "static"
                  ? "domain tests and build passed; browser persistence/reload unverified"
                  : "real SQLite persistence and HTTP injection passed; TCP/browser runtime unverified";
    console.log(`[${example.id}] passed`);
  } catch (error) {
    result.details = error instanceof Error ? error.message : String(error);
    console.error(`[${example.id}] failed: ${result.details.slice(-2000)}`);
    process.exitCode = 1;
  }
  await persist();
}
const previous = await readFile(join(output, "results.json"), "utf8").catch(
  () => "[]",
);
console.log(
  `Validation results: ${join(output, "results.json")} (${JSON.parse(previous).length} cases)`,
);
