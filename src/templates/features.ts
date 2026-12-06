import { ProjectError } from "../domain/errors.js";
import { parseProfile } from "../domain/profile.js";
import { recommend } from "../domain/recommend.js";
import type { SetupPlan } from "../setup/contracts.js";
import { renderStarter } from "./index.js";
import type { FileMap } from "./types.js";
import { jsonFile } from "./types.js";
import { authFiles, authMigration } from "./auth.js";
import { jobFiles, jobsMigration, poolSource } from "./jobs.js";
import { uploadFiles, uploadsMigration } from "./uploads.js";
import { localServiceFiles } from "./local-services.js";

export const featureRegistry = [
  {
    id: "backend",
    requires: [],
    description:
      "Shared Fastify task API with typed client and environment contract",
  },
  {
    id: "auth",
    requires: [],
    description:
      "Better Auth email/password sessions and tenant-owned data on PostgreSQL",
  },
  {
    id: "jobs",
    requires: [],
    description:
      "Persistent PostgreSQL queue and independently runnable worker",
  },
  {
    id: "uploads",
    requires: ["auth"],
    description:
      "Authenticated bounded upload storage and owner-only downloads",
  },
] as const;
export function applyFeatureLayers(input: FileMap, plan: SetupPlan): FileMap {
  const files = { ...input };
  const features = plan.features ?? [];
  if (features.includes("backend")) {
    const profile = parseProfile({
      ...plan.profile,
      app: "api",
      architecture: "auto",
      cloud: "local",
    });
    const recommendation = recommend(profile, plan.snapshot.catalog);
    const backend = renderStarter({
      recommendation,
      catalog: plan.snapshot.catalog,
    });
    for (const [path, data] of Object.entries(backend))
      files[`backend/${path}`] = data;
    // The generated backend has no project-maker completion marker of its own;
    // its files participate in the root artifact and root completion manifest.
    const pkg = JSON.parse(files["package.json"]!) as {
      workspaces?: string[];
      scripts: Record<string, string>;
    };
    pkg.workspaces = ["backend"];
    pkg.scripts["dev:backend"] = "npm --workspace backend run dev";
    pkg.scripts["build:backend"] = "npm --workspace backend run build";
    pkg.scripts["check:backend"] = "npm --workspace backend run check";
    pkg.scripts.build += " && npm run build:backend";
    pkg.scripts.check += " && npm run check:backend";
    files["package.json"] = jsonFile(pkg);
    files["backend/server/cors.ts"] = corsSource;
    files["backend/server/app.ts"] = files["backend/server/app.ts"]!.replace(
      'import Fastify from "fastify";',
      'import Fastify from "fastify";\nimport { registerClientOrigin } from "./cors.js";',
    ).replace(
      "  configureErrors(app);",
      "  registerClientOrigin(app);\n  configureErrors(app);",
    );
    const mobile = plan.profile.app === "mobile";
    files["src/api.ts"] = clientSource(mobile);
    files["src/storage.ts"] =
      'export { loadTasks, addTask, completeTask, removeTask } from "./api' +
      (mobile ? '";\n' : '.js";\n');
    files[".env.example"] =
      `${mobile ? "EXPO_PUBLIC_API_BASE_URL" : "VITE_API_BASE_URL"}=http://127.0.0.1:3001\n`;
    files["backend/.env.example"] =
      (files["backend/.env.example"] ?? "") +
      "CLIENT_ORIGIN=http://127.0.0.1:5173\n";
    if (mobile) {
      const app = files["App.tsx"]!;
      if (!app.includes("async function commit(next: Task[])"))
        throw new ProjectError(
          "FEATURE_TRANSFORM",
          "Mobile application changed beyond its supported backend transform.",
        );
      files["App.tsx"] = app
        .replace(
          'import { createTask, updateTask, type Task } from "./shared/tasks";',
          'import type { Task } from "./shared/tasks";',
        )
        .replace(
          'import { loadTasks, saveTasks } from "./src/storage";',
          'import { loadTasks, addTask, completeTask, removeTask } from "./src/storage";',
        )
        .replace(
          "async function commit(next: Task[])",
          "async function commit(action: () => Promise<void>)",
        )
        .replace(
          "await saveTasks(next); setTasks(next);",
          "await action(); setTasks(await loadTasks());",
        )
        .replace(
          "[createTask(title, Date.now().toString(36)+Math.random().toString(36).slice(2),new Date().toISOString()), ...tasks]",
          "() => addTask(title)",
        )
        .replace(
          "tasks.map((item) => item.id===task.id?updateTask(item,!item.completed):item)",
          "() => completeTask(task.id,!task.completed)",
        )
        .replace(
          "tasks.filter((item) => item.id!==task.id)",
          "() => removeTask(task.id)",
        );
    }
    files["docs/BACKEND.md"] =
      `# Shared data\n\nRun npm run dev:backend in one terminal and npm run dev in another. Root npm install installs both workspaces. Copy .env.example to .env to select the public API origin; never put database URLs or secrets in public variables. The backend allows CLIENT_ORIGIN exactly; set it to the browser URL Expo/Vite prints.\n\nAndroid emulators use http://10.0.2.2:3001 for the host machine; devices require a reachable host and HTTPS outside local development. Localhost on a phone refers to the phone. Network errors preserve committed UI state. This is online shared storage; no offline conflict resolution is promised. The default task API is unauthenticated until the auth module is selected.\n`;
  }
  const serverPrefix = features.includes("backend") ? "backend/" : "";
  const server =
    ["web", "api"].includes(plan.profile.app) || features.includes("backend");
  const modules = features.filter((f) => f !== "backend");
  if (modules.length && plan.profile.architecture === "microservices")
    throw new ProjectError(
      "FEATURE_TOPOLOGY_UNSUPPORTED",
      "Server feature modules currently support thin/modular application ownership. Services require explicit per-service integration.",
    );
  if (features.includes("auth") && plan.profile.app === "mobile")
    throw new ProjectError(
      "NATIVE_AUTH_UNSUPPORTED",
      "Native authentication needs secure token/deep-link integration. The current auth module supports web, static-with-backend and API recipes.",
    );
  if (
    server &&
    recommend(plan.profile, plan.snapshot.catalog).topology !==
      "microservices" &&
    (modules.length ||
      recommend(plan.profile, plan.snapshot.catalog).storage === "postgres" ||
      features.includes("backend"))
  ) {
    const local = localServiceFiles(plan.id);
    for (const [path, data] of Object.entries(local))
      files[serverPrefix + path] = data;
    const pkg = JSON.parse(files[serverPrefix + "package.json"]!) as {
      dependencies: Record<string, string>;
      optionalDependencies?: Record<string, string>;
      devDependencies: Record<string, string>;
      scripts: Record<string, string>;
    };
    Object.assign(pkg.scripts, {
      "db:up": "node scripts/db.mjs up",
      "db:status": "node scripts/db.mjs status",
      "db:down": "node scripts/db.mjs down",
    });
    const env =
      "--env-file-if-exists=.project-maker/database.env --env-file-if-exists=.env";
    for (const [name, command] of Object.entries(pkg.scripts))
      if (!name.startsWith("db:")) {
        if (command.startsWith("node --env-file-if-exists=.env "))
          pkg.scripts[name] = command.replace("--env-file-if-exists=.env", env);
        else if (command.startsWith("next "))
          pkg.scripts[name] =
            `node ${env} node_modules/next/dist/bin/next ${command.slice(5)}`;
      }
    if (modules.length) {
      pkg.dependencies.pg = plan.snapshot.catalog.versions.pg;
      if (pkg.optionalDependencies) delete pkg.optionalDependencies.pg;
      files[serverPrefix + "server/features/pool.ts"] = poolSource;
      pkg.scripts.test = `node ${env} node_modules/vitest/vitest.mjs run`;
      if (pkg.scripts["test:coverage"])
        pkg.scripts["test:coverage"] =
          `node ${env} node_modules/vitest/vitest.mjs run --coverage`;
      if (features.includes("jobs")) {
        for (const [path, data] of Object.entries(jobFiles()))
          files[serverPrefix + path] = data;
        pkg.scripts.worker = `node ${env} --import tsx server/features/worker.ts`;
        pkg.scripts["job:enqueue"] =
          `node ${env} --import tsx server/features/enqueue.ts`;
      }
      if (features.includes("auth")) {
        const version = plan.snapshot.extras?.["better-auth"];
        const cli = plan.snapshot.extras?.auth;
        if (!version || !cli)
          throw new ProjectError(
            "AUTH_GROUP_UNAVAILABLE",
            "Auth needs pinned Better Auth and official auth CLI versions. Resolve --channel fresh, or provide a frozen snapshot.",
          );
        pkg.dependencies["better-auth"] = version;
        pkg.devDependencies.auth = cli;
        const base =
          plan.adapter === "next"
            ? "http://127.0.0.1:3000"
            : "http://127.0.0.1:3001";
        for (const [path, data] of Object.entries(
          authFiles(base, features.includes("backend")),
        )) {
          if (path.startsWith("src/")) {
            if (plan.profile.app !== "api") files[path] = data;
          } else files[serverPrefix + path] = data;
        }
        delete files[serverPrefix + "tests/http.test.ts"];
        files[serverPrefix + "server/app.ts"] = authApp(
          plan.profile.app === "web" && !serverPrefix,
          features.includes("uploads"),
          Boolean(serverPrefix),
        );
        files[serverPrefix + "scripts/auth-migrate.mjs"] =
          authMigrationRunner(cli);
        pkg.scripts["auth:migrate"] = `node ${env} scripts/auth-migrate.mjs`;
        files[serverPrefix + ".env.example"] =
          (files[serverPrefix + ".env.example"] ?? "") +
          `BETTER_AUTH_URL=${base}\nBETTER_AUTH_SECRET=\nCLIENT_ORIGIN=http://127.0.0.1:5173\n`;
        if (plan.profile.app !== "api") {
          const root = JSON.parse(files["package.json"]!) as {
            dependencies: Record<string, string>;
          };
          root.dependencies["better-auth"] = version;
          files["package.json"] = jsonFile(root);
          const component =
            plan.adapter === "next" ? "src/workspace.tsx" : "src/App.tsx";
          files[component] =
            files[component]!.replace(
              "export function App()",
              "function Workspace()",
            ) +
            "\nexport function App() {return <AuthGate><Workspace /></AuthGate>;}\n";
          if (plan.adapter === "next")
            files[component] = files[component]!.replace(
              /^"use client";\n/,
              "",
            );
          files[component] =
            (plan.adapter === "next" ? '"use client";\n' : "") +
            'import { AuthGate } from "./AuthGate.js";\n' +
            files[component];
          const css =
            plan.adapter === "next" ? "src/app/globals.css" : "src/styles.css";
          files[css] =
            (files[css] ?? "") +
            "\n.auth-panel{max-width:540px;margin:12vh auto;padding:32px;background:#191d16;border:1px solid #343c2d;border-radius:14px}.auth-panel label{display:grid;gap:8px;margin:20px 0}.auth-panel input{padding:14px;border:1px solid #47523c;background:#111510;color:#e8eddf;border-radius:6px}.auth-panel button{margin:10px 12px 0 0;padding:12px 18px}\n";
          if (serverPrefix) {
            const rootPkg = JSON.parse(files["package.json"]!) as {
              dependencies: Record<string, string>;
            };
            rootPkg.dependencies["better-auth"] = version;
            files["package.json"] = jsonFile(rootPkg);
          } else pkg.dependencies["better-auth"] = version;
        }
      }
      if (features.includes("uploads"))
        for (const [path, data] of Object.entries(uploadFiles()))
          files[serverPrefix + path] = data;
      const migrations = [
        features.includes("auth") ? authMigration : "",
        features.includes("jobs") ? jobsMigration : "",
        features.includes("uploads") ? uploadsMigration : "",
      ].join("\n");
      files[serverPrefix + "server/features/migrate.ts"] =
        `import {makePool} from "./pool.js";\nconst pool=makePool();try{await pool.query(${JSON.stringify(migrations)});}finally{await pool.end();}\n`;
      pkg.scripts["db:migrate"] =
        `${features.includes("auth") ? "npm run auth:migrate && " : ""}node ${env} --import tsx server/features/migrate.ts`;
    }
    files[serverPrefix + "package.json"] = jsonFile(pkg);
    files[serverPrefix + ".gitignore"] =
      (files[serverPrefix + ".gitignore"] ?? "") + ".project-maker/\n";
    files["docs/FEATURES.md"] =
      `# Project services\n\nSelected modules: ${features.join(", ") || "local PostgreSQL helper"}. Local helper commands are explicit: npm run ${serverPrefix ? "--workspace backend " : ""}db:up, db:status, and db:down. Docker uses a project-and-directory-specific namespace, a loopback-only allocated port and a local random password. Down retains the volume. Configuration lives in ${serverPrefix}.project-maker/database.env, with file permissions 0600; no existing .env is replaced. Relocating a project with existing service state requires inspection instead of silently operating another namespace.\n\n${modules.length ? `Run npm run ${serverPrefix ? "--workspace backend " : ""}db:migrate after starting/configuring PostgreSQL. Feature modules require DATABASE_URL; auth also requires a random BETTER_AUTH_SECRET and exact BETTER_AUTH_URL/CLIENT_ORIGIN. The helper supplies a local secret. Production requires HTTPS and managed secret injection. Use one migration job before starting concurrent instances.\n` : ""}\n${features.includes("auth") ? "Auth uses the pinned Better Auth library/CLI, signup/signin/session/signout and per-user task ownership. API clients send cookies and an exact trusted Origin for mutations. Browser clients provide signin/signup UI. Native token/deep-link support is not implemented, so native auth combinations are rejected. Email verification/password-recovery delivery requires a separately configured email service.\n" : ""}\n${features.includes("jobs") ? "Run npm run worker separately; enqueue with npm run job:enqueue -- 'A message'. PostgreSQL stores retries, dead letters and 30-second leases. Concurrent workers use SKIP LOCKED and token fencing. The implemented echo result is idempotent by job ID. Longer/custom handlers need heartbeat/timeout and their own idempotency contract before being added.\n" : ""}\n${features.includes("uploads") ? "Uploads accept JSON {filename,mime,data} with canonical base64, up to 1 MiB of UTF-8 text/PNG/JPEG. GET /api/uploads lists the current user's files. GET /api/uploads/:id returns a 60-second signed download path that still requires the owner's session. Local private files persist under UPLOAD_ROOT or data/uploads; attach a durable private volume and backups for deployment. Managed object-store integration is a separate adapter.\n" : ""}\nReal PostgreSQL/auth/worker/upload probes are separate from source compilation. Unavailable service checks prevent promotion; source-ready status does not imply live service execution.\n`;
  }
  if (modules.length && files["README.md"])
    files["README.md"] +=
      "\n## Selected server modules\n\nThis project's feature contract takes precedence over the base sample scope above. Use docs/FEATURES.md for PostgreSQL, migrations, auth and workers; selected modules require PostgreSQL for local development. Read docs/DEPLOYMENT.md before deployment.\n";
  if (features.includes("auth") && files["README.md"])
    files["README.md"] = files["README.md"]!.replace(
      "The sample has no authentication: add account boundaries and authorization before exposing private data.",
      "The selected auth module adds account boundaries and private task ownership; configure secrets and migrations as described in docs/FEATURES.md.",
    ).replace(
      "The default task API is unauthenticated until the auth module is selected.",
      "The selected auth module protects task access with account sessions.",
    );
  return files;
}
const corsSource = `import type { FastifyInstance } from "fastify";
export function registerClientOrigin(app: FastifyInstance): void {
  const configured = process.env.CLIENT_ORIGIN ?? "http://127.0.0.1:5173";
  const origin = new URL(configured);
  if (!["http:","https:"].includes(origin.protocol) || origin.username || origin.password || origin.origin !== configured) throw new Error("CLIENT_ORIGIN must be an exact HTTP(S) origin.");
  app.addHook("onRequest",async (request,reply) => {
    if (!request.headers.origin) return;
    if (request.headers.origin !== configured) return reply.code(403).send({error:"Origin is not allowed."});
    reply.header("Access-Control-Allow-Origin",configured).header("Vary","Origin").header("Access-Control-Allow-Credentials","true").header("Access-Control-Allow-Methods","GET,POST,PATCH,DELETE,OPTIONS").header("Access-Control-Allow-Headers","Content-Type,Authorization");
  });
  app.options("/api/*",async (_request,reply) => reply.code(204).send());
}
`;
function clientSource(mobile: boolean): string {
  return `import { normalizeTitle, parseTasks, type Task } from "../shared/tasks${mobile ? "" : ".js"}";
const configured = ${mobile ? "process.env.EXPO_PUBLIC_API_BASE_URL" : "import.meta.env.VITE_API_BASE_URL as string | undefined"} ?? "http://127.0.0.1:3001";
const url = new URL(configured);
if (!["http:","https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error("Public API base must be an HTTP(S) URL without credentials.");
export const apiBase = url.toString().replace(/\\/$/, "");
async function request(path: string,method = "GET",body?: unknown): Promise<unknown> {
  const response = await fetch(apiBase + "/api/tasks" + path,{method,headers:{"content-type":"application/json"},credentials:"include",...(body === undefined ? {} : {body:JSON.stringify(body)}),signal:AbortSignal.timeout(10000)});
  if (!response.ok) throw new Error("API request failed (" + response.status + "). Retry when connected.");
  return response.status === 204 ? undefined : response.json();
}
export async function loadTasks(): Promise<Task[]> {return parseTasks(await request(""));}
export async function addTask(title: string): Promise<void> {await request("","POST",{title:normalizeTitle(title)});}
export async function completeTask(id: string,completed: boolean): Promise<void> {await request("/"+encodeURIComponent(id),"PATCH",{completed});}
export async function removeTask(id: string): Promise<void> {await request("/"+encodeURIComponent(id),"DELETE");}
`;
}

function authApp(web: boolean, uploads: boolean, shared: boolean): string {
  return `import Fastify from "fastify";\nimport {configureErrors} from "./errors.js";\nimport {registerAuth} from "./features/auth-routes.js";\n${shared ? 'import {registerClientOrigin} from "./cors.js";\n' : ""}${web ? 'import {serveBrowser} from "./static.js";\n' : ""}${uploads ? 'import {registerUploads} from "./features/uploads.js";\n' : ""}export async function createApp(){const app=Fastify({logger:process.env.NODE_ENV!=="test",bodyLimit:${uploads ? "2*1024*1024" : "16384"},ajv:{customOptions:{coerceTypes:false,removeAdditional:false}}});${shared ? "registerClientOrigin(app);" : ""}configureErrors(app);${uploads ? "const {auth,pool}=" : ""}await registerAuth(app);${uploads ? "await registerUploads(app,pool,auth);" : ""}app.get("/health",async()=>({status:"ok"}));${web ? "serveBrowser(app);" : ""}return app;}\n`;
}
function authMigrationRunner(version: string): string {
  return `import {spawn} from "node:child_process";\nimport {createRequire} from "node:module";\nimport {readFile,realpath} from "node:fs/promises";\nimport {join,sep} from "node:path";\nconst require=createRequire(import.meta.url);let entry;for(const folder of require.resolve.paths("auth")??[]){try{const root=await realpath(join(folder,"auth"));const pkg=JSON.parse(await readFile(join(root,"package.json"),"utf8"));if(pkg.name!=="auth"||pkg.version!==${JSON.stringify(version)})continue;const bin=typeof pkg.bin==="string"?pkg.bin:pkg.bin?.auth;if(typeof bin!=="string")continue;const path=await realpath(join(root,bin));if(!path.startsWith(root+sep))throw new Error("Unsafe auth CLI entrypoint");entry=path;break;}catch{/* Try the next installed workspace dependency directory. */}}if(!entry)throw new Error("Install the pinned auth CLI before migrating.");const child=spawn(process.execPath,[entry,"migrate","--config","server/features/auth.config.ts","--yes"],{stdio:"inherit",shell:false,env:{...process.env,CI:"1"}});child.on("error",()=>{process.exitCode=1;});child.on("exit",code=>{process.exitCode=code??1;});\n`;
}
