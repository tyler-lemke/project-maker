import type { FastifyError, FastifyInstance } from "fastify";
export function configureErrors(app: FastifyInstance): void {
  app.setErrorHandler<FastifyError>((error, request, reply) => {
    if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) return reply.code(error.statusCode).send({ error: "Invalid request." });
    request.log.error({ err: error }, "Request failed");
    return reply.code(500).send({ error: "Unexpected server error." });
  });
}
