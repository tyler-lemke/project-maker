import { titleOf } from "../domain/profile.js";
import { browserFiles } from "./browser.js";
import { cliStarterFiles } from "./cli-starter.js";
import { commonFiles, packageFile } from "./common.js";
import { desktopFiles, desktopScripts, includePath } from "./desktop.js";
import { extensionFiles } from "./extension.js";
import { clientGuide } from "./guides.js";
import { mobileFiles } from "./mobile.js";
import { serverFiles } from "./server.js";
import type { FileMap, TemplateContext } from "./types.js";

export function renderStarter(ctx: TemplateContext): FileMap {
  const rec = ctx.recommendation;
  const v = ctx.catalog.versions;
  const files = commonFiles(ctx);
  const dependencies: Record<string, string> = {};
  const scripts: Record<string, string> = {};
  const extra: Record<string, unknown> = {};
  const server = rec.profile.app === "web" || rec.profile.app === "api";
  const services = rec.topology === "microservices";
  if (server) {
    Object.assign(files, serverFiles(ctx));
    dependencies.fastify = v.fastify;
    scripts["dev:server"] =
      `node --env-file-if-exists=.env --import tsx ${services ? "server/gateway.ts" : "server/main.ts"}`;
    scripts.build = "tsc -p tsconfig.server.json";
    scripts.start = services
      ? "node --env-file-if-exists=.env scripts/run.mjs production"
      : "node --env-file-if-exists=.env dist/server/main.js";
    if (rec.storage === "postgres") extra.optionalDependencies = { pg: v.pg };
    if (services) {
      scripts["dev:tasks"] =
        "node --env-file-if-exists=.env --import tsx services/tasks/main.ts";
      scripts["dev:activity"] =
        "node --env-file-if-exists=.env --import tsx services/activity/main.ts";
      scripts["start:tasks"] =
        "node --env-file-if-exists=.env dist/services/tasks/main.js";
      scripts["start:activity"] =
        "node --env-file-if-exists=.env dist/services/activity/main.js";
      scripts["start:gateway"] =
        "node --env-file-if-exists=.env dist/server/gateway.js";
    }
    scripts.dev = "node --env-file-if-exists=.env scripts/run.mjs";
    files["scripts/run.mjs"] = supervisorSource(
      services,
      rec.profile.app === "web",
    );
  }
  if (rec.profile.app === "web" || rec.profile.app === "static") {
    Object.assign(files, browserFiles(ctx));
    Object.assign(dependencies, { react: v.react, "react-dom": v.reactDom });
    extra.devDependencies = {
      "@vitejs/plugin-react": v.viteReact,
      "@types/react": v.reactTypes,
      "@types/react-dom": v.reactDomTypes,
    };
    scripts["dev:web"] = "vite";
    scripts.build = server
      ? "tsc -p tsconfig.server.json && vite build"
      : "tsc --noEmit && vite build";
    if (!server) {
      scripts.dev = "vite";
      scripts.start = "vite preview --host 127.0.0.1";
    }
  } else if (rec.profile.app === "mobile") {
    Object.assign(files, mobileFiles(ctx));
    Object.assign(dependencies, {
      expo: v.expo,
      react: v.react,
      "react-dom": v.reactDom,
      "react-native": v.reactNative,
      "react-native-web": v.reactNativeWeb,
      "expo-file-system": v.expoFileSystem,
      "react-native-safe-area-context": v.safeArea,
    });
    extra.main = "index.ts";
    extra.devDependencies = { "@types/react": v.reactTypes };
    Object.assign(scripts, {
      dev: "expo start",
      android: "expo start --android",
      ios: "expo start --ios",
      web: "expo start --web",
      build: "expo export --platform web",
    });
  } else if (rec.profile.app === "extension") {
    Object.assign(files, extensionFiles(ctx));
    dependencies.valibot = v.valibot;
    extra.devDependencies = { wxt: v.wxt };
    Object.assign(scripts, {
      dev: "wxt",
      "dev:firefox": "wxt -b firefox",
      build: "wxt build",
      "build:firefox": "wxt build -b firefox",
      zip: "wxt zip",
      "zip:firefox": "wxt zip -b firefox",
      typecheck: "wxt prepare && tsc --noEmit",
      postinstall: "wxt prepare",
    });
  } else if (rec.profile.app === "desktop") {
    Object.assign(files, desktopFiles(ctx));
    dependencies["@tauri-apps/api"] = v.tauriApi;
    extra.devDependencies = { "@tauri-apps/cli": v.tauriCli };
    extra.checks = ["npm run check:rust"];
    Object.assign(scripts, desktopScripts(rec.profile.name, rec.qualityTier));
    files["tsconfig.json"] = includePath(
      files["tsconfig.json"] ?? "{}",
      "scripts",
    );
  } else if (rec.profile.app === "cli") {
    Object.assign(files, cliStarterFiles(ctx));
    dependencies.commander = v.commander;
    extra.bin = { [rec.profile.name]: "dist/src/main.js" };
    Object.assign(scripts, {
      dev: "node --import tsx src/main.ts",
      build: "tsc -p tsconfig.build.json",
      start: "node dist/src/main.js",
    });
  }
  files["package.json"] = packageFile(ctx, dependencies, scripts, extra);
  files["README.md"] = readme(ctx);
  return files;
}

function supervisorSource(services: boolean, web: boolean): string {
  const dev = ["node --import tsx server/main.ts"];
  const prod = ["dist/server/main.js"];
  if (services) {
    dev.splice(
      0,
      1,
      "node --import tsx services/tasks/main.ts",
      "node --import tsx services/activity/main.ts",
      "node --import tsx server/gateway.ts",
    );
    prod.splice(
      0,
      1,
      "dist/services/tasks/main.js",
      "dist/services/activity/main.js",
      "dist/server/gateway.js",
    );
  }
  return `import { spawn } from "node:child_process";
const production = process.argv.includes("production");
const entries = production ? ${JSON.stringify(prod)} : ${JSON.stringify(dev.map((s) => s.replace("node ", "")))};
const children = [];
let stopping = false;
let timer;
function stop(code = 0) {
  if (stopping) return; stopping = true; process.exitCode = code;
  for (const child of children) child.kill("SIGTERM");
  timer = setTimeout(() => { for (const child of children) if (child.exitCode === null) child.kill("SIGKILL"); }, 5000);
  timer.unref();
}
function launch(args, port) {
  const child = spawn(process.execPath, args, { stdio: "inherit", env: { ...process.env, ...(port ? { PORT: String(port) } : {}) } });
  children.push(child);
  child.on("error", (error) => { console.error(error.message); stop(1); });
  child.on("exit", (code) => { if (!stopping) stop(code || 1); if (children.every((item) => item.exitCode !== null || item.signalCode !== null)) clearTimeout(timer); });
}
${services ? "for (const [index, entry] of entries.entries())" : "for (const entry of entries)"} launch(production ? [entry] : entry.split(" "), ${services ? "[3002,3003,Number(process.env.PORT ?? 3001)][index]" : "Number(process.env.PORT ?? 3001)"});
${web ? 'if (!production) launch(["node_modules/vite/bin/vite.js"]);' : ""}
process.once("SIGINT", () => stop(0)); process.once("SIGTERM", () => stop(0));
`;
}

function readme(ctx: TemplateContext): string {
  const rec = ctx.recommendation;
  const server = rec.profile.app === "web" || rec.profile.app === "api";
  const guide = clientGuide(rec);
  const commands =
    rec.profile.app === "cli"
      ? 'npm run build\nnode dist/src/main.js add "Ship something"\nnode dist/src/main.js list'
      : "npm run dev";
  return `# ${titleOf(rec.profile.name)}

A working ${rec.profile.app} starter generated with Project Maker.

## Run locally

Requires Node.js 24+ and npm. No cloud account or API key is needed.${guide?.prerequisites ? "\n" + guide.prerequisites : ""}

\`\`\`sh
npm install
${commands}
\`\`\`

${guide ? guide.run : rec.profile.app === "web" || rec.profile.app === "static" ? "Open the Vite URL printed by the development server (usually http://127.0.0.1:5173)." : rec.profile.app === "api" ? "API: http://127.0.0.1:3001/api/tasks. Health: /health." : rec.profile.app === "mobile" ? "Use the Expo QR code or npm run web. Native builds need the matching Expo Go/development build and Android/iOS tooling." : "Use --help for commands and --json for machine output. --data-file overrides the default local user config file."}

## Verify and build

\`\`\`sh
npm run check
npm run build
${guide ? guide.package : server || rec.profile.app === "static" ? "npm start" : rec.profile.app === "mobile" ? "# dist contains the exported web application" : "node dist/src/main.js --help"}
\`\`\`

${server ? "The production server serves the browser build and API on the same origin. API-only starters expose JSON routes. Local binding defaults to 127.0.0.1; containers explicitly set HOST=0.0.0.0. The sample has no authentication: add account boundaries and authorization before exposing private data." : ""}

## Decisions

- Stack: ${rec.stack.join(" + ")}
- Topology: ${rec.topology}
- Deployment storage: ${rec.storage}
- Local storage: ${rec.localStorage}
- Hosting guidance: ${rec.hosting}
- Tooling tier: ${rec.qualityTier}

See [the architecture record](docs/ARCHITECTURE.md) for reasons, source links and evolution guidance.

${
  rec.storage === "postgres"
    ? `## Enable PostgreSQL

Development defaults to SQLite under data/. The optional pg driver can be omitted for local development.
Set DATABASE_URL to explicitly activate PostgreSQL. A configured connection never falls back to SQLite.
Production (NODE_ENV=production) requires the database URLs for this PostgreSQL recipe.
${rec.topology === "microservices" ? "Activity separately requires ACTIVITY_DATABASE_URL; its database and credentials belong only to that service." : ""}

\`\`\`sh
npm install pg@${ctx.catalog.versions.pg}
docker compose up -d --wait
cp .env.example .env
npm run dev
\`\`\`

The initial idempotent schema migration runs before listening. Add versioned migrations and a single migration job before concurrent production releases. Compose passwords are local examples; inject managed credentials at deployment. Do not expose database ports publicly.
`
    : server
      ? "## SQLite\n\nLocal data persists under data/. Use one application instance with a durable volume. Node 24 SQLite is experimental; migrate behind the repository interface when native stable driver requirements or distributed writes demand it. Back up the database including WAL consistently.\n"
      : ""
}

${
  rec.topology === "microservices"
    ? `## Independent services

- npm run dev:tasks — task domain on port 3002.
- npm run dev:activity — independent activity journal on port 3003.
- npm run dev:server — gateway on port 3001.
- npm run dev — supervise all services ${rec.profile.app === "web" ? "and the browser dev server" : ""}.

Gateway routes /api/tasks and /api/activity to their respective owners with timeouts.
POST /api/activity accepts {"message":"A milestone"}. Activity is a separate journal; task mutations do not promise automatic activity events. Introduce a durable outbox if your product needs atomic events.
TASKS_URL and ACTIVITY_URL configure upstream origins in separately deployed environments.
`
    : ""
}

## Deployment

${guide ? guide.deployment : rec.hosting === "aws" ? "Build the container after npm install creates a lockfile. Run independent services or the monolith on ECS with PostgreSQL in RDS, private networking, injected secrets and HTTPS at your load balancer. Provisioning is deliberately a separate operation. Set NODE_ENV=production and HOST=0.0.0.0. This starter does not create AWS resources." : rec.profile.app === "mobile" ? "Use Expo development builds, then EAS Build for native distribution. Serve the exported web build from static hosting. A native-device run is a separate check from web export." : rec.profile.app === "cli" ? "Commit a lockfile, build the CLI, choose a scoped npm package name and remove private:true before publishing. Native secrets and cloud services are outside this sample." : rec.profile.app === "static" ? "Deploy dist/web to a static host/CDN and enable HTTPS. Browser tasks remain per-device." : "Commit your generated lockfile and build the Dockerfile. Choose a container host; inject DATABASE_URL for managed PostgreSQL, set NODE_ENV=production and HOST=0.0.0.0, and terminate HTTPS at the host. SQLite requires a durable volume and one instance."}

## Sample scope

Server starters list the latest 100 tasks. Add cursor pagination, authorization, observability and workload-specific indexes as the product grows. Slider values are design intent, not measured capacity. No deployment or billing operation was performed by generation.

project-maker.json records the normalized inputs, generator/catalog identity and hashes of generated files before dependency installation. Preserve the referenced catalog/pack when reproducing a project. Its absence or malformed contents indicates incomplete generation. The generator refuses existing destinations, including incomplete ones.
`;
}
