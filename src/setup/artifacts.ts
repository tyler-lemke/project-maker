import { lstat, mkdir, open } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { ProjectError } from "../domain/errors.js";
import { ensureCache, readRecord, writeRecord } from "./cache.js";
import {
  artifactDigest,
  parseArtifact,
  type SetupPlan,
  type SourceArtifact,
} from "./contracts.js";
import type { Sources } from "./compose.js";
import { byteDigest, publishSources, validateSources } from "./filesystem.js";
import { cacheInventory } from "./cache-manager.js";

export function captureArtifact(
  plan: SetupPlan,
  files: Sources,
): SourceArtifact {
  validateSources(files);
  const artifact: SourceArtifact = {
    schemaVersion: 1,
    kind: "source-artifact",
    id: "0".repeat(64),
    plan,
    files: [...files]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([path, file]) => ({
        path,
        bytes: file.data.length,
        sha256: byteDigest(file.data),
        executable: file.executable,
      })),
    ...(files.has("package-lock.json")
      ? { lockDigest: byteDigest(files.get("package-lock.json")!.data) }
      : {}),
  };
  artifact.id = artifactDigest(artifact);
  return parseArtifact(artifact);
}
async function blobDirectory(cache: string): Promise<string> {
  const path = join(cache, "blobs");
  await mkdir(path, { mode: 0o700 }).catch((error) => {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  });
  if (!(await lstat(path)).isDirectory())
    throw new ProjectError(
      "UNSAFE_CACHE",
      "Blob store must be a real directory.",
    );
  return path;
}
export async function readBlob(
  path: string,
  bytes: number,
  hash: string,
): Promise<Buffer> {
  const stat = await lstat(path).catch(() => {
    throw new ProjectError(
      "BLOB_UNAVAILABLE",
      `Required source blob ${hash} is unavailable. Restore/export the complete artifact.`,
      1,
    );
  });
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.nlink !== 1 ||
    stat.size !== bytes
  )
    throw new ProjectError("CORRUPT_BLOB", `Invalid source blob ${hash}.`, 1);
  const handle = await open(path, "r");
  try {
    const opened = await handle.stat();
    if (opened.ino !== stat.ino || opened.dev !== stat.dev)
      throw new ProjectError(
        "CACHE_CHANGED",
        "Blob changed during reading.",
        1,
      );
    const data = await handle.readFile();
    if (data.length !== bytes || byteDigest(data) !== hash)
      throw new ProjectError(
        "CORRUPT_BLOB",
        `Source blob checksum failed: ${hash}.`,
        1,
      );
    return data;
  } finally {
    await handle.close();
  }
}
export async function storeArtifact(
  artifact: SourceArtifact,
  files: Sources,
  cache?: string,
): Promise<string> {
  const parsed = parseArtifact(artifact);
  const root = await ensureCache(cache);
  const blobs = await blobDirectory(root);
  const inventory = await cacheInventory(root);
  const unique = new Map(parsed.files.map((item) => [item.sha256, item.bytes]));
  let addedBytes = 0;
  for (const [hash, bytes] of unique)
    if (!(await lstat(join(blobs, hash)).catch(() => undefined)))
      addedBytes += bytes;
  if (inventory.blobBytes + addedBytes > 512 * 1024 * 1024)
    throw new ProjectError(
      "CACHE_FULL",
      "Source cache exceeds 512 MiB. Export records and explicitly prune unreferenced blobs or select a different cache.",
      1,
    );
  for (const item of parsed.files) {
    const data = files.get(item.path)?.data;
    if (!data || data.length !== item.bytes || byteDigest(data) !== item.sha256)
      throw new ProjectError(
        "ARTIFACT_CONTENT",
        `Source does not match artifact: ${item.path}.`,
      );
    const path = join(blobs, item.sha256);
    let handle;
    try {
      handle = await open(path, "wx", 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      await readBlob(path, item.bytes, item.sha256);
      continue;
    }
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    const indexPath = join(root, "owned-blobs.json");
    const index = (await readRecord(indexPath, 8 * 1024 * 1024)) as
      | {
          schemaVersion?: number;
          kind?: string;
          hashes?: Record<string, number>;
        }
      | undefined;
    if (
      index &&
      (index.schemaVersion !== 1 ||
        index.kind !== "owned-blobs" ||
        !index.hashes ||
        Object.entries(index.hashes).some(
          ([hash, bytes]) =>
            !/^[a-f0-9]{64}$/.test(hash) ||
            !Number.isSafeInteger(bytes) ||
            bytes < 0,
        ))
    )
      throw new ProjectError(
        "CORRUPT_CACHE",
        "Invalid blob ownership index.",
        1,
      );
    await writeRecord(indexPath, {
      schemaVersion: 1,
      kind: "owned-blobs",
      hashes: { ...index?.hashes, [item.sha256]: item.bytes },
    });
  }
  const path = join(root, `artifact-${parsed.id}.json`);
  const previous = await readRecord(path, 8 * 1024 * 1024);
  if (previous) {
    if (parseArtifact(previous).id !== parsed.id)
      throw new ProjectError(
        "CORRUPT_ARTIFACT",
        "Artifact identity changed.",
        1,
      );
  } else await writeRecord(path, parsed);
  return path;
}
export async function loadArtifact(
  reference: string,
  cache?: string,
): Promise<{ artifact: SourceArtifact; files: Sources }> {
  const root = await ensureCache(cache);
  const path = /^[a-f0-9]{64}$/.test(reference)
    ? join(root, `artifact-${reference}.json`)
    : resolve(reference);
  const raw = await readRecord(path, 8 * 1024 * 1024);
  if (!raw)
    throw new ProjectError(
      "ARTIFACT_UNAVAILABLE",
      `Source artifact is unavailable: ${path}.`,
      1,
    );
  const artifact = parseArtifact(raw);
  // Exported artifacts use a sibling blobs/ directory; cached artifacts do too.
  const files: Sources = new Map();
  for (const item of artifact.files)
    files.set(item.path, {
      data: await readBlob(
        join(dirname(path), "blobs", item.sha256),
        item.bytes,
        item.sha256,
      ),
      executable: item.executable,
    });
  return { artifact, files };
}
export async function exportArtifact(
  reference: string,
  destination: string,
  cache?: string,
): Promise<string> {
  const { artifact, files } = await loadArtifact(reference, cache);
  const output: Sources = new Map();
  for (const item of artifact.files)
    output.set(`blobs/${item.sha256}`, {
      data: files.get(item.path)!.data,
      executable: false,
    });
  output.set("artifact.json", {
    data: Buffer.from(JSON.stringify(artifact, null, 2) + "\n"),
    executable: false,
  });
  const path = resolve(destination);
  return publishSources(basename(path), output, {
    output: dirname(path),
    manifest: "artifact.json",
  });
}
export async function publishArtifact(
  artifact: SourceArtifact,
  files: Sources,
  options: {
    name?: string;
    output?: string;
    signal?: AbortSignal;
    afterWrite?: (path: string, target: string) => void | Promise<void>;
  } = {},
): Promise<string> {
  const parsed = parseArtifact(artifact);
  for (const item of parsed.files) {
    const source = files.get(item.path);
    if (
      !source ||
      source.data.length !== item.bytes ||
      byteDigest(source.data) !== item.sha256 ||
      source.executable !== item.executable
    )
      throw new ProjectError(
        "ARTIFACT_CONTENT",
        `Artifact content differs: ${item.path}.`,
      );
  }
  if (files.size !== parsed.files.length)
    throw new ProjectError(
      "ARTIFACT_CONTENT",
      "Artifact contains unexpected files.",
    );
  const output = new Map(files);
  output.set("project-maker.json", {
    data: Buffer.from(
      JSON.stringify(
        {
          schemaVersion: 2,
          generatorVersion: parsed.plan.generatorVersion,
          profile: parsed.plan.profile,
          recipe: parsed.plan.recipe,
          artifact: parsed.id,
          plan: parsed.plan,
          files: parsed.files,
          sourceReady: true,
        },
        null,
        2,
      ) + "\n",
    ),
    executable: false,
  });
  return publishSources(options.name ?? parsed.plan.profile.name, output, {
    ...options,
    manifest: "project-maker.json",
  });
}
