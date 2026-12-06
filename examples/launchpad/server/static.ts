import { readFile } from "node:fs/promises";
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
