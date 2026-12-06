import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { ProjectError } from "../domain/errors.js";
import { readJson } from "../domain/json.js";

export function cacheDirectory(path?: string): string {
  return resolve(
    path ?? join(tmpdir(), `project-maker-${process.getuid?.() ?? "local"}`),
  );
}
export async function ensureCache(path?: string): Promise<string> {
  const root = cacheDirectory(path);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const stat = await lstat(root);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new ProjectError("UNSAFE_CACHE", "Cache must be a real directory.");
  return root;
}
export async function writeRecord(path: string, value: unknown): Promise<void> {
  const previous = await lstat(path).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  });
  if (
    previous &&
    (!previous.isFile() || previous.isSymbolicLink() || previous.nlink !== 1)
  )
    throw new ProjectError(
      "UNSAFE_CACHE",
      "Cache record must be a regular, unlinked file.",
    );
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }
    const current = await lstat(path).catch(() => undefined);
    if (
      previous &&
      (!current || current.dev !== previous.dev || current.ino !== previous.ino)
    )
      throw new ProjectError(
        "CACHE_CHANGED",
        "Cache record changed during update.",
      );
    if (!previous && current)
      throw new ProjectError(
        "CACHE_CHANGED",
        "Another process created this cache record.",
      );
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}
export async function readRecord(
  path: string,
  maxBytes = 2 * 1024 * 1024,
): Promise<unknown | undefined> {
  const stat = await lstat(path).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  });
  if (!stat) return undefined;
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)
    throw new ProjectError(
      "UNSAFE_CACHE",
      "Cache record must be a regular, unlinked file.",
    );
  return readJson(path, maxBytes);
}
