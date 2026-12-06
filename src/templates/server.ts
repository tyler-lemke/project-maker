import type { FileMap, TemplateContext } from "./types.js";
import { jsonFile } from "./types.js";

function databaseSource(postgres: boolean): string {
  return `import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";

export type Row = Record<string, string | number | null>;
export interface Database {
  query(sql: string, values?: (string | number)[]): Promise<Row[]>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}
interface Pool {
  query(sql: string, values?: (string | number)[]): Promise<{ rows: Row[] }>;
  end(): Promise<void>;
  on(event: "error", listener: (error: Error) => void): void;
}
export async function openDatabase(name: string, envKey = "DATABASE_URL", path?: string): Promise<Database> {
  const url = process.env[envKey];
  ${postgres ? 'if (process.env.NODE_ENV === "production" && !url && !path) throw new Error(envKey + " is required for this PostgreSQL recipe in production.");' : ""}
  if (url && !path) {
    let PoolClass: new (config: { connectionString: string; connectionTimeoutMillis: number; max: number; statement_timeout: number }) => Pool;
    try { PoolClass = (createRequire(import.meta.url)("pg") as { Pool: typeof PoolClass }).Pool; }
    catch { throw new Error("PostgreSQL is configured, but pg is missing. Run npm install pg before starting."); }
    const pool = new PoolClass({ connectionString: url, connectionTimeoutMillis: 5000, max: 10, statement_timeout: 10000 });
    pool.on("error", (error) => console.error("PostgreSQL pool error:", error.message));
    try { await pool.query("SELECT 1"); } catch (error) { await pool.end(); throw error; }
    if (process.env.NODE_ENV !== "test") console.info("Storage: PostgreSQL via " + envKey);
    return { query: async (sql, values) => (await pool.query(sql, values)).rows, exec: async (sql) => { await pool.query(sql); }, close: () => pool.end() };
  }
  const location = path ?? join(process.cwd(), "data", name + ".db");
  if (!path) await mkdir(join(process.cwd(), "data"), { recursive: true });
  const db = new DatabaseSync(location, { timeout: 5000 });
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  if (!path && process.env.NODE_ENV !== "test") console.info("Storage: SQLite at " + location);
  return {
    query: async (sql, values = []) => {
      const parameters: (string | number)[] = [];
      const sqliteSql = sql.replace(/\\$(\\d+)/g, (_, index: string) => { const value = values[Number(index) - 1]; if (value === undefined) throw new Error("Missing SQL parameter."); parameters.push(value); return "?"; });
      return db.prepare(sqliteSql).all(...parameters) as Row[];
    },
    exec: async (sql) => { db.exec(sql); },
    close: async () => { db.close(); },
  };
}
`;
}

function repositorySource(dbImport: string, taskImport: string): string {
  return `import { randomUUID } from "node:crypto";
import { createTask, type Task } from "${taskImport}";
import { openDatabase, type Row } from "${dbImport}";

export interface TaskRepository {
  list(): Promise<Task[]>;
  create(title: unknown): Promise<Task>;
  complete(id: string, completed: boolean): Promise<Task | undefined>;
  remove(id: string): Promise<boolean>;
  close(): Promise<void>;
}
// Migration 001. Keep future migrations versioned; use one migration job for production releases.
const migration001 = "CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL, completed INTEGER NOT NULL DEFAULT 0 CHECK (completed IN (0,1)), created_at TEXT NOT NULL); CREATE INDEX IF NOT EXISTS tasks_created_at ON tasks(created_at, id);";
function taskFromRow(row: Row): Task { return { id: String(row.id), title: String(row.title), completed: Number(row.completed) === 1, createdAt: String(row.created_at) }; }
export async function createRepository(path?: string): Promise<TaskRepository> {
  const db = await openDatabase("tasks", "DATABASE_URL", path);
  try { await db.exec(migration001); } catch (error) { await db.close(); throw error; }
  return {
    list: async () => (await db.query("SELECT * FROM tasks ORDER BY created_at DESC, id DESC LIMIT 100")).map(taskFromRow),
    create: async (title) => {
      const task = createTask(title, randomUUID(), new Date().toISOString());
      await db.query("INSERT INTO tasks (id, title, completed, created_at) VALUES ($1, $2, 0, $3) RETURNING id", [task.id, task.title, task.createdAt]);
      return task;
    },
    complete: async (id, completed) => { const rows = await db.query("UPDATE tasks SET completed = $1 WHERE id = $2 RETURNING *", [Number(completed), id]); return rows[0] ? taskFromRow(rows[0]) : undefined; },
    remove: async (id) => (await db.query("DELETE FROM tasks WHERE id = $1 RETURNING id", [id])).length === 1,
    close: () => db.close(),
  };
}
`;
}

function routesSource(repoImport: string, domainImport: string): string {
  return `import type { FastifyInstance } from "fastify";
import { normalizeTitle } from "${domainImport}";
import type { TaskRepository } from "${repoImport}";

export function registerTasks(app: FastifyInstance, repository: TaskRepository): void {
  app.get("/api/tasks", async () => repository.list());
  app.post<{ Body: { title: unknown } }>("/api/tasks", {
    schema: { body: { type: "object", required: ["title"], additionalProperties: false, properties: { title: { type: "string", minLength: 1, maxLength: 200 } } } },
  }, async (request, reply) => {
    let title: string;
    try { title = normalizeTitle(request.body.title); } catch { return reply.code(400).send({ error: "Use a title between 1 and 200 characters." }); }
    return reply.code(201).send(await repository.create(title));
  });
  app.patch<{ Params: { id: string }; Body: { completed: boolean } }>("/api/tasks/:id", {
    schema: { body: { type: "object", required: ["completed"], additionalProperties: false, properties: { completed: { type: "boolean" } } } },
  }, async (request, reply) => { const task = await repository.complete(request.params.id, request.body.completed); return task ?? reply.code(404).send({ error: "Task not found." }); });
  app.delete<{ Params: { id: string } }>("/api/tasks/:id", async (request, reply) => {
    if (!await repository.remove(request.params.id)) return reply.code(404).send({ error: "Task not found." });
    return reply.code(204).send();
  });
  app.addHook("onClose", () => repository.close());
}
`;
}

const hostSource = `import type { FastifyInstance } from "fastify";
export async function listen(app: FastifyInstance, defaultPort: number): Promise<void> {
  const text = process.env.PORT ?? String(defaultPort);
  const port = Number(text);
  if (!/^\\d+$/.test(text) || !Number.isInteger(port) || port < 1 || port > 65535) { await app.close(); throw new Error("PORT must be an integer from 1 to 65535."); }
  let stopping = false;
  const stop = async () => { if (stopping) return; stopping = true; await app.close(); };
  process.once("SIGINT", () => { void stop(); });
  process.once("SIGTERM", () => { void stop(); });
  try { await app.listen({ port, host: process.env.HOST ?? "127.0.0.1" }); }
  catch (error) { await app.close(); throw error; }
}
`;

const staticSource = `import { readFile } from "node:fs/promises";
import { resolve, sep, extname } from "node:path";
import type { FastifyInstance } from "fastify";

export function serveBrowser(app: FastifyInstance): void {
  const root = resolve("dist/web");
  const mime: Record<string, string> = { ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".html": "text/html" };
  app.setNotFoundHandler(async (request, reply) => {
    const rawPath = request.url.split("?")[0] ?? "/";
    if (rawPath === "/api" || rawPath.startsWith("/api/") || !["GET", "HEAD"].includes(request.method)) return reply.code(404).send({ error: "Not found." });
    let pathname: string;
    try { pathname = decodeURIComponent(rawPath); } catch { return reply.code(400).send({ error: "Invalid path." }); }
    const file = resolve(root, "." + pathname);
    if (file !== root && !file.startsWith(root + sep)) return reply.code(400).send({ error: "Invalid path." });
    try { const content = await readFile(file); return reply.type(mime[extname(file)] ?? "application/octet-stream").send(content); }
    catch { if (extname(pathname)) return reply.code(404).send({ error: "Asset not found." }); }
    try { return reply.type("text/html").send(await readFile(resolve(root, "index.html"))); }
    catch { return reply.code(503).send({ error: "Browser assets missing. Run npm run build." }); }
  });
}
`;

function composeFile(services: boolean): string {
  const names = services ? ["tasks", "activity"] : ["tasks"];
  return `services:\n${names
    .map(
      (name, i) => `  ${name}-db:
    image: postgres:17-alpine
    environment:
      POSTGRES_USER: ${name}
      POSTGRES_PASSWORD: local-${name}-only
      POSTGRES_DB: ${name}
    ports: ["127.0.0.1:${5432 + i}:5432"]
    volumes: ["${name}-data:/var/lib/postgresql/data"]
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U ${name} -d ${name}"]
      interval: 2s
      timeout: 3s
      retries: 20
`,
    )
    .join(
      "",
    )}volumes:\n${names.map((name) => `  ${name}-data: {}`).join("\n")}\n`;
}

export function serverFiles(ctx: TemplateContext): FileMap {
  const rec = ctx.recommendation;
  const services = rec.topology === "microservices";
  const modular = rec.topology === "modular";
  const repoPath = modular
    ? "server/modules/tasks/repository.ts"
    : services
      ? "services/tasks/repository.ts"
      : "server/repository.ts";
  const routesPath = modular
    ? "server/modules/tasks/routes.ts"
    : services
      ? "services/tasks/routes.ts"
      : "server/routes.ts";
  const dbImport = modular
    ? "../../infrastructure/database.js"
    : services
      ? "../../server/infrastructure/database.js"
      : "./infrastructure/database.js";
  const domainImport = modular
    ? "../../../shared/tasks.js"
    : services
      ? "../../shared/tasks.js"
      : "../shared/tasks.js";
  const files: FileMap = {
    "server/infrastructure/database.ts": databaseSource(
      rec.storage === "postgres",
    ),
    "server/host.ts": hostSource,
    "server/errors.ts": `import type { FastifyError, FastifyInstance } from "fastify";
export function configureErrors(app: FastifyInstance): void {
  app.setErrorHandler<FastifyError>((error, request, reply) => {
    if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) return reply.code(error.statusCode).send({ error: "Invalid request." });
    request.log.error({ err: error }, "Request failed");
    return reply.code(500).send({ error: "Unexpected server error." });
  });
}
`,
    [repoPath]: repositorySource(dbImport, domainImport),
    [routesPath]: routesSource("./repository.js", domainImport),
    "tsconfig.server.json": jsonFile({
      extends: "./tsconfig.json",
      compilerOptions: {
        noEmit: false,
        outDir: "dist",
        rootDir: ".",
        sourceMap: true,
      },
      include: ["server/**/*.ts", "services/**/*.ts", "shared/**/*.ts"],
      exclude: ["tests"],
    }),
    ".env.example": `# npm run dev loads .env. Copy this file to .env only when enabling PostgreSQL.\n# Development without a URL uses local SQLite. Production PostgreSQL recipes require these URLs.\nDATABASE_URL=postgresql://tasks:local-tasks-only@127.0.0.1:5432/tasks\n${services ? "ACTIVITY_DATABASE_URL=postgresql://activity:local-activity-only@127.0.0.1:5433/activity\n" : ""}HOST=127.0.0.1\n`,
    "tests/repository.test.ts": `import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createRepository } from "../${repoPath.replace(/\.ts$/, ".js")}";
it("persists CRUD and completion across a real database reopen", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tasks-test-"));
  try {
    const path = join(dir, "tasks.db");
    let repo = await createRepository(path);
    const task = await repo.create("Ship the app");
    expect(await repo.complete(task.id, true)).toMatchObject({ completed: true });
    expect(await repo.complete("missing", true)).toBeUndefined();
    await repo.close();
    repo = await createRepository(path);
    try { expect(await repo.list()).toEqual([{ ...task, completed: true }]); expect(await repo.remove(task.id)).toBe(true); expect(await repo.remove(task.id)).toBe(false); expect(await repo.list()).toEqual([]); }
    finally { await repo.close(); }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
`,
  };
  if (rec.profile.app === "web") files["server/static.ts"] = staticSource;
  if (!services) {
    const routeImport = modular ? "./modules/tasks/routes.js" : "./routes.js";
    const repositoryImport = modular
      ? "./modules/tasks/repository.js"
      : "./repository.js";
    files["server/app.ts"] = `import Fastify from "fastify";
import { registerTasks } from "${routeImport}";
import { createRepository, type TaskRepository } from "${repositoryImport}";
import { configureErrors } from "./errors.js";
${rec.profile.app === "web" ? 'import { serveBrowser } from "./static.js";' : ""}
export async function createApp(repository?: TaskRepository) {
  const app = Fastify({ logger: process.env.NODE_ENV !== "test", bodyLimit: 16384, ajv: { customOptions: { coerceTypes: false, removeAdditional: false } } });
  configureErrors(app);
  registerTasks(app, repository ?? await createRepository());
  app.get("/health", async () => ({ status: "ok" }));
  ${rec.profile.app === "web" ? "serveBrowser(app);" : ""}
  return app;
}
`;
    files["server/main.ts"] =
      `import { createApp } from "./app.js";\nimport { listen } from "./host.js";\nawait listen(await createApp(), 3001);\n`;
    files["tests/http.test.ts"] = `import { expect, it } from "vitest";
import { createApp } from "../server/app.js";
import { createRepository } from "../${repoPath.replace(/\.ts$/, ".js")}";
it("HTTP routes validate input and report missing tasks", async () => {
  const app = await createApp(await createRepository(":memory:"));
  try {
    app.get("/test-error", async () => { throw new Error("private database detail"); });
    const failure = await app.inject({method:"GET",url:"/test-error"});
    expect(failure.statusCode).toBe(500);
    expect(failure.json()).toEqual({error:"Unexpected server error."});
    expect((await app.inject({method:"GET",url:"/api"})).statusCode).toBe(404);
    expect((await app.inject({method:"POST",url:"/api/tasks",payload:{title:" "}})).statusCode).toBe(400);
    expect((await app.inject({method:"POST",url:"/api/tasks",payload:{title:42}})).statusCode).toBe(400);
    const created = await app.inject({method:"POST",url:"/api/tasks",payload:{title:"Build"}});
    expect(created.statusCode).toBe(201);
    const id = (created.json() as {id:string}).id;
    expect((await app.inject({method:"PATCH",url:"/api/tasks/"+id,payload:{completed:true}})).statusCode).toBe(200);
    expect((await app.inject({method:"PATCH",url:"/api/tasks/"+id,payload:{completed:"yes"}})).statusCode).toBe(400);
    expect((await app.inject({method:"DELETE",url:"/api/tasks/"+id})).statusCode).toBe(204);
    expect((await app.inject({method:"DELETE",url:"/api/tasks/"+id})).statusCode).toBe(404);
  } finally { await app.close(); }
});
`;
  } else {
    Object.assign(files, serviceFiles(rec.profile.app === "web"));
    files["tests/services.test.ts"] = `import { expect, it } from "vitest";
import { createTasksApp } from "../services/tasks/app.js";
import { createActivityApp } from "../services/activity/app.js";
import { createGatewayApp } from "../server/gateway-app.js";
import { createRepository } from "../services/tasks/repository.js";
import { openDatabase } from "../server/infrastructure/database.js";
it("services keep independent persistence and validate their real HTTP routes", async () => {
  const tasks = await createTasksApp(await createRepository(":memory:"));
  const activity = await createActivityApp(await openDatabase("activity", "ACTIVITY_DATABASE_URL", ":memory:"));
  try {
    const created = await tasks.inject({method:"POST",url:"/api/tasks",payload:{title:"Ship"}});
    expect(created.statusCode).toBe(201);
    expect((await activity.inject({method:"GET",url:"/api/activity"})).json()).toEqual([]);
    expect((await tasks.inject({method:"POST",url:"/api/tasks",payload:{title:42}})).statusCode).toBe(400);
    expect((await activity.inject({method:"POST",url:"/api/activity",payload:{message:" "}})).statusCode).toBe(400);
    expect((await activity.inject({method:"POST",url:"/api/activity",payload:{message:"A milestone"}})).statusCode).toBe(201);
    expect((await activity.inject({method:"GET",url:"/api/activity"})).json()).toHaveLength(1);
    expect((await tasks.inject({method:"GET",url:"/api/tasks"})).json()).toHaveLength(1);
  } finally { await tasks.close(); await activity.close(); }
});
it("gateway checks upstream origins and reports a real unreachable service", async () => {
  expect(() => createGatewayApp({tasks:"https://user:password@example.com"})).toThrow(/origin/);
  expect(() => createGatewayApp({activity:"file:///etc/passwd"})).toThrow(/origin/);
  const gateway = createGatewayApp({tasks:"http://127.0.0.1:1",activity:"http://127.0.0.1:1"});
  try {
    expect((await gateway.inject({method:"GET",url:"/health"})).json()).toEqual({status:"ok"});
    const unavailable = await gateway.inject({method:"GET",url:"/api/tasks"});
    expect(unavailable.statusCode).toBe(502);
    expect(unavailable.json()).toEqual({error:"Service unavailable."});
  } finally { await gateway.close(); }
});
`;
  }
  if (rec.storage === "postgres") files["compose.yaml"] = composeFile(services);
  files["Dockerfile"] =
    `FROM node:24-alpine AS build\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci\nCOPY . .\nRUN npm run build\nENV NODE_ENV=production HOST=0.0.0.0\nEXPOSE 3001\nCMD ["npm", "start"]\n`;
  files[".dockerignore"] = "node_modules\ndist\n.git\n.env\ndata\ncoverage\n";
  return files;
}

function serviceFiles(web: boolean): FileMap {
  return {
    "services/tasks/main.ts": `import { createTasksApp } from "./app.js";
import { listen } from "../../server/host.js";
await listen(await createTasksApp(), 3002);
`,
    "services/tasks/app.ts": `import Fastify from "fastify";
import { registerTasks } from "./routes.js";
import { createRepository, type TaskRepository } from "./repository.js";
import { configureErrors } from "../../server/errors.js";
export async function createTasksApp(repository?: TaskRepository) {
const app = Fastify({ logger: process.env.NODE_ENV !== "test", bodyLimit: 16384, ajv: { customOptions: { coerceTypes: false, removeAdditional: false } } });
configureErrors(app);
registerTasks(app, repository ?? await createRepository());
app.get("/health", async () => ({ status: "ok" }));
return app;
}
`,
    "services/activity/main.ts": `import { createActivityApp } from "./app.js";
import { listen } from "../../server/host.js";
await listen(await createActivityApp(), 3003);
`,
    "services/activity/app.ts": `import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { openDatabase, type Database } from "../../server/infrastructure/database.js";
import { normalizeTitle } from "../../shared/tasks.js";
import { configureErrors } from "../../server/errors.js";
export async function createActivityApp(database?: Database) {
const db = database ?? await openDatabase("activity", "ACTIVITY_DATABASE_URL");
try { await db.exec("CREATE TABLE IF NOT EXISTS activity (id TEXT PRIMARY KEY, message TEXT NOT NULL, created_at TEXT NOT NULL);"); } catch (error) { await db.close(); throw error; }
const app = Fastify({ logger: process.env.NODE_ENV !== "test", bodyLimit: 16384, ajv: { customOptions: { coerceTypes: false, removeAdditional: false } } });
configureErrors(app);
app.get("/health", async () => ({ status: "ok" }));
app.get("/api/activity", async () => db.query("SELECT * FROM activity ORDER BY created_at DESC, id DESC LIMIT 100"));
app.post<{Body:{message:unknown}}>("/api/activity", { schema: { body: { type: "object", required: ["message"], additionalProperties: false, properties: { message: { type: "string", minLength: 1, maxLength: 200 } } } } }, async (request, reply) => {
  let message: string; try { message = normalizeTitle(request.body.message); } catch { return reply.code(400).send({error:"Use a message between 1 and 200 characters."}); }
  const rows = await db.query("INSERT INTO activity (id, message, created_at) VALUES ($1, $2, $3) RETURNING *", [randomUUID(), message, new Date().toISOString()]);
  return reply.code(201).send(rows[0]);
});
app.addHook("onClose", () => db.close());
return app;
}
`,
    "server/gateway.ts": `import { createGatewayApp } from "./gateway-app.js";
import { listen } from "./host.js";
await listen(createGatewayApp(), 3001);
`,
    "server/gateway-app.ts": `import Fastify from "fastify";
import { configureErrors } from "./errors.js";
${web ? 'import { serveBrowser } from "./static.js";' : ""}
function upstream(text: string): URL { const url = new URL(text); if (!["http:","https:"].includes(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error("Upstream must be an HTTP(S) origin without credentials or a path."); return url; }
export function createGatewayApp(config: {tasks?: string;activity?: string} = {}) {
const tasks = upstream(config.tasks ?? process.env.TASKS_URL ?? "http://127.0.0.1:3002");
const activity = upstream(config.activity ?? process.env.ACTIVITY_URL ?? "http://127.0.0.1:3003");
const app = Fastify({logger:process.env.NODE_ENV !== "test",bodyLimit:16384});
configureErrors(app);
app.get("/health", async () => ({status:"ok"}));
for (const path of ["/api/tasks", "/api/tasks/*", "/api/activity"]) app.route({ method: ["GET", "POST", "PATCH", "DELETE"], url: path, handler: async (request, reply) => {
  const origin = request.url.startsWith("/api/activity") ? activity : tasks;
  const url = new URL(origin); url.pathname = request.url.split("?")[0] ?? "/"; url.search = request.url.includes("?") ? request.url.slice(request.url.indexOf("?")) : "";
  try {
    const response = await fetch(url, { method: request.method, headers: { "content-type": "application/json" }, ...(request.body === undefined || request.method === "GET" ? {} : {body:JSON.stringify(request.body)}), signal: AbortSignal.timeout(5000) });
    return reply.code(response.status).type(response.headers.get("content-type") ?? "application/json").send(Buffer.from(await response.arrayBuffer()));
  } catch (error) { const timeout = error instanceof Error && error.name === "TimeoutError"; return reply.code(timeout ? 504 : 502).send({error:timeout ? "Service request timed out." : "Service unavailable."}); }
} });
${web ? "serveBrowser(app);" : ""}
return app;
}
`,
  };
}
