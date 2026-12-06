import type { FastifyInstance } from "fastify";
import { normalizeTitle } from "../shared/tasks.js";
import type { TaskRepository } from "./repository.js";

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
