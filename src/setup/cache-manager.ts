import { lstat, readFile, readdir, unlink } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { ProjectError } from "../domain/errors.js";
import { cacheDirectory, readRecord } from "./cache.js";
import { parseArtifact } from "./contracts.js";

export async function cacheInventory(cache?: string): Promise<{
  root: string;
  artifacts: {
    id: string;
    recipe: string;
    lockCaptured: boolean;
    createdAt: string;
    bytes: number;
  }[];
  blobBytes: number;
  corrupt: string[];
}> {
  const root = cacheDirectory(cache);
  const artifacts: {
    id: string;
    recipe: string;
    lockCaptured: boolean;
    createdAt: string;
    bytes: number;
  }[] = [];
  const corrupt: string[] = [];
  const entries = await readdir(root).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  });
  for (const name of entries.filter((name) =>
    /^artifact-[a-f0-9]{64}\.json$/.test(name),
  )) {
    try {
      const artifact = parseArtifact(
        await readRecord(join(root, name), 8 * 1024 * 1024),
      );
      if (name !== `artifact-${artifact.id}.json`)
        throw new Error("Identity mismatch");
      artifacts.push({
        id: artifact.id,
        recipe: artifact.plan.recipe,
        lockCaptured: Boolean(artifact.lockDigest),
        createdAt: artifact.plan.createdAt,
        bytes: artifact.files.reduce((n, f) => n + f.bytes, 0),
      });
    } catch {
      corrupt.push(name);
    }
  }
  let blobBytes = 0;
  for (const name of await readdir(join(root, "blobs")).catch(() => []))
    if (/^[a-f0-9]{64}$/.test(name)) {
      const stat = await lstat(join(root, "blobs", name));
      if (stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1)
        blobBytes += stat.size;
      else corrupt.push(`blobs/${name}`);
    }
  return { root, artifacts, blobBytes, corrupt };
}
/** Explicit garbage collection of unreferenced, regular blobs only. Never remove source records or child-created directories. */
export async function pruneCache(
  cache?: string,
  olderThanDays = 30,
): Promise<{ removed: string[]; bytes: number; preservedArtifacts: number }> {
  if (
    !Number.isFinite(olderThanDays) ||
    olderThanDays < 0 ||
    olderThanDays > 36500
  )
    throw new ProjectError("INVALID_AGE", "Cache age must be 0–36500 days.");
  const inventory = await cacheInventory(cache);
  if (inventory.corrupt.length)
    throw new ProjectError(
      "CORRUPT_CACHE",
      "Cache pruning requires every source record to be readable; repair/restore corrupt records first.",
      1,
      { records: inventory.corrupt },
    );
  const referenced = new Set<string>();
  for (const record of inventory.artifacts)
    for (const file of parseArtifact(
      await readRecord(
        join(inventory.root, `artifact-${record.id}.json`),
        8 * 1024 * 1024,
      ),
    ).files)
      referenced.add(file.sha256);
  const removed: string[] = [];
  let bytes = 0;
  const index = (await readRecord(
    join(inventory.root, "owned-blobs.json"),
    8 * 1024 * 1024,
  )) as
    | { schemaVersion?: number; kind?: string; hashes?: Record<string, number> }
    | undefined;
  if (!index)
    return { removed, bytes, preservedArtifacts: inventory.artifacts.length };
  if (
    index.schemaVersion !== 1 ||
    index.kind !== "owned-blobs" ||
    !index.hashes ||
    Object.entries(index.hashes).some(
      ([hash, size]) =>
        !/^[a-f0-9]{64}$/.test(hash) ||
        !Number.isSafeInteger(size) ||
        size < 0 ||
        size > 16 * 1024 * 1024,
    )
  )
    throw new ProjectError("CORRUPT_CACHE", "Invalid blob ownership index.", 1);
  for (const name of await readdir(join(inventory.root, "blobs")).catch(
    () => [],
  )) {
    if (
      !/^[a-f0-9]{64}$/.test(name) ||
      referenced.has(name) ||
      index.hashes[name] === undefined
    )
      continue;
    const path = join(inventory.root, "blobs", name);
    const stat = await lstat(path);
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.nlink !== 1 ||
      stat.mtimeMs > Date.now() - olderThanDays * 86400000
    )
      continue;
    if (
      stat.size !== index.hashes[name] ||
      createHash("sha256")
        .update(await readFile(path))
        .digest("hex") !== name
    )
      continue;
    const current = await lstat(path);
    if (current.ino !== stat.ino || current.dev !== stat.dev)
      throw new ProjectError(
        "CACHE_CHANGED",
        "Cache changed during pruning.",
        1,
      );
    await unlink(path);
    removed.push(name);
    bytes += stat.size;
  }
  return { removed, bytes, preservedArtifacts: inventory.artifacts.length };
}
