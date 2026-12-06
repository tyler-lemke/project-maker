import type { FastifyInstance } from "fastify";
export async function listen(app: FastifyInstance, defaultPort: number): Promise<void> {
  const text = process.env.PORT ?? String(defaultPort);
  const port = Number(text);
  if (!/^\d+$/.test(text) || !Number.isInteger(port) || port < 1 || port > 65535) { await app.close(); throw new Error("PORT must be an integer from 1 to 65535."); }
  let stopping = false;
  const stop = async () => { if (stopping) return; stopping = true; await app.close(); };
  process.once("SIGINT", () => { void stop(); });
  process.once("SIGTERM", () => { void stop(); });
  try { await app.listen({ port, host: process.env.HOST ?? "127.0.0.1" }); }
  catch (error) { await app.close(); throw error; }
}
