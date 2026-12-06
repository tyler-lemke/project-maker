import Fastify from "fastify";
import { registerTasks } from "./routes.js";
import { createRepository, type TaskRepository } from "./repository.js";
import { configureErrors } from "./errors.js";
import { serveBrowser } from "./static.js";
export async function createApp(repository?: TaskRepository) {
  const app = Fastify({ logger: process.env.NODE_ENV !== "test", bodyLimit: 16384, ajv: { customOptions: { coerceTypes: false, removeAdditional: false } } });
  configureErrors(app);
  registerTasks(app, repository ?? await createRepository());
  app.get("/health", async () => ({ status: "ok" }));
  serveBrowser(app);
  return app;
}
