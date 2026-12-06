import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rmdir,
  unlink,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { ProjectError, messageOf } from "../domain/errors.js";
import { validatePaths } from "../generator/pack.js";
import { artifactLimits } from "./contracts.js";
import type { Sources } from "./compose.js";

export const byteDigest = (value: Uint8Array): string =>
  createHash("sha256").update(value).digest("hex");
export function validateSources(files: Sources, allowManifest = false): void {
  validatePaths([...files.keys()], allowManifest, artifactLimits.files);
  let total = 0;
  for (const file of files.values()) {
    total += file.data.length;
    if (file.data.length > artifactLimits.fileBytes)
      throw new ProjectError("FILE_TOO_LARGE", "Source file exceeds 16 MiB.");
  }
  if (total > artifactLimits.totalBytes)
    throw new ProjectError("ARTIFACT_TOO_LARGE", "Source exceeds 128 MiB.");
}
export async function importSources(root: string): Promise<Sources> {
  const files: Sources = new Map();
  let directoryCount = 0;
  let total = 0;
  const walk = async (relative: string): Promise<void> => {
    const directory = join(root, relative);
    if (!(await lstat(directory)).isDirectory())
      throw new ProjectError(
        "UNSAFE_IMPORT",
        "Source directories must be real directories.",
      );
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      // A creator may initialize Git. It is not part of the source artifact.
      if (path === ".git" && entry.isDirectory()) continue;
      if (entry.isDirectory()) {
        validatePaths([`${path}/placeholder`], false, artifactLimits.files);
        if (++directoryCount > artifactLimits.files)
          throw new ProjectError(
            "TOO_MANY_FILES",
            "Upstream source has too many directories.",
          );
        await walk(path);
        continue;
      }
      const stat = await lstat(join(root, path));
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)
        throw new ProjectError(
          "UNSAFE_IMPORT",
          `Refusing nonregular or linked source: ${path}.`,
        );
      if (
        path
          .split("/")
          .some((segment) =>
            [
              ".npmrc",
              ".env",
              ".aws",
              ".ssh",
              ".claude",
              ".codex",
              ".agents",
              ".cursor",
            ].includes(segment.toLowerCase()),
          ) ||
        /(?:^|\/)\.env\.(?!example$|sample$)/i.test(path)
      )
        throw new ProjectError(
          "UNSAFE_IMPORT",
          `Refusing credential or tool-permission source: ${path}.`,
        );
      if (
        stat.size > artifactLimits.fileBytes ||
        (total += stat.size) > artifactLimits.totalBytes ||
        files.size >= artifactLimits.files
      )
        throw new ProjectError(
          "ARTIFACT_TOO_LARGE",
          "Upstream source exceeds size limits.",
        );
      validatePaths([path], false, artifactLimits.files);
      const handle = await open(join(root, path), "r");
      try {
        const opened = await handle.stat();
        if (
          opened.dev !== stat.dev ||
          opened.ino !== stat.ino ||
          opened.size !== stat.size
        )
          throw new ProjectError(
            "SOURCE_CHANGED",
            `Source changed during import: ${path}.`,
          );
        const data = Buffer.alloc(stat.size + 1);
        let length = 0;
        while (length < data.length) {
          const result = await handle.read(
            data,
            length,
            data.length - length,
            null,
          );
          if (!result.bytesRead) break;
          length += result.bytesRead;
        }
        if (length !== stat.size)
          throw new ProjectError(
            "SOURCE_CHANGED",
            `Source changed during import: ${path}.`,
          );
        files.set(path, {
          data: data.subarray(0, length),
          executable: Boolean(stat.mode & 0o111),
        });
      } finally {
        await handle.close();
      }
    }
  };
  await walk("");
  validateSources(files);
  return files;
}
interface Owned {
  path: string;
  dev: number;
  ino: number;
  directory: boolean;
  hash?: string;
}
export async function publishSources(
  name: string,
  files: Sources,
  options: {
    output?: string;
    signal?: AbortSignal;
    manifest?: string;
    afterWrite?: (path: string, target: string) => void | Promise<void>;
  } = {},
): Promise<string> {
  if (!/^[a-z][a-z0-9-]{0,62}$/.test(name))
    throw new ProjectError("INVALID_NAME", "Invalid destination name.");
  validateSources(files, true);
  const parent = await realpath(resolve(options.output ?? process.cwd())).catch(
    () => {
      throw new ProjectError(
        "INVALID_OUTPUT",
        "Output parent must be an existing directory.",
      );
    },
  );
  if (!(await lstat(parent)).isDirectory())
    throw new ProjectError(
      "INVALID_OUTPUT",
      "Output parent must be a directory.",
    );
  const target = join(parent, name);
  const owned: Owned[] = [];
  const directories = new Map<string, Owned>();
  const record = async (path: string, directory: boolean, hash?: string) => {
    const stat = await lstat(path);
    const entry: Owned = {
      path,
      dev: stat.dev,
      ino: stat.ino,
      directory,
      ...(hash ? { hash } : {}),
    };
    owned.push(entry);
    if (directory) directories.set(path, entry);
  };
  const abort = () => {
    if (options.signal?.aborted)
      throw new ProjectError("CANCELLED", "Source publication cancelled.", 130);
  };
  const checkDirectory = async (path: string) => {
    const original = directories.get(path)!;
    const current = await lstat(path);
    if (
      !current.isDirectory() ||
      current.dev !== original.dev ||
      current.ino !== original.ino
    )
      throw new ProjectError(
        "DESTINATION_CHANGED",
        "Owned destination directory changed during publication.",
        1,
      );
  };
  try {
    abort();
    try {
      await mkdir(target, { mode: 0o755 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST")
        throw new ProjectError(
          "TARGET_EXISTS",
          `Destination exists: ${target}. Choose another name; existing files are preserved.`,
        );
      throw error;
    }
    await record(target, true);
    const paths = [...files.keys()]
      .filter((path) => path !== options.manifest)
      .sort();
    if (options.manifest) {
      if (!files.has(options.manifest))
        throw new ProjectError(
          "MISSING_MANIFEST",
          "Completion manifest is required.",
        );
      paths.push(options.manifest);
    }
    for (const path of paths) {
      abort();
      await checkDirectory(target);
      let cursor = target;
      const directory = dirname(path);
      if (directory !== ".")
        for (const part of directory.split("/")) {
          cursor = join(cursor, part);
          if (!directories.has(cursor)) {
            await mkdir(cursor);
            await record(cursor, true);
          } else await checkDirectory(cursor);
        }
      const file = files.get(path)!;
      const destination = join(target, path);
      const handle = await open(
        destination,
        "wx",
        file.executable ? 0o755 : 0o644,
      );
      const stat = await handle.stat();
      const entry: Owned = {
        path: destination,
        dev: stat.dev,
        ino: stat.ino,
        directory: false,
      };
      owned.push(entry);
      try {
        await handle.writeFile(file.data);
        await handle.sync();
        entry.hash = byteDigest(file.data);
      } finally {
        await handle.close();
      }
      await options.afterWrite?.(path, target);
    }
    abort();
    return target;
  } catch (error) {
    const leftovers: string[] = [];
    for (const entry of [...owned].reverse())
      try {
        const stat = await lstat(entry.path);
        if (stat.dev !== entry.dev || stat.ino !== entry.ino) {
          leftovers.push(entry.path);
          continue;
        }
        if (entry.directory) await rmdir(entry.path);
        else {
          if (entry.hash) {
            const handle = await open(entry.path, "r");
            try {
              if (byteDigest(await handle.readFile()) !== entry.hash) {
                leftovers.push(entry.path);
                continue;
              }
            } finally {
              await handle.close();
            }
          }
          await unlink(entry.path);
        }
      } catch (cleanupError) {
        if ((cleanupError as NodeJS.ErrnoException).code !== "ENOENT")
          leftovers.push(entry.path);
      }
    if (leftovers.length)
      throw new ProjectError(
        "INCOMPLETE_CLEANUP",
        `${messageOf(error)} Modified or unrelated paths remain at ${target}.`,
        error instanceof ProjectError ? error.exitCode : 1,
        { leftovers },
      );
    throw error instanceof ProjectError
      ? error
      : new ProjectError("PUBLICATION_FAILED", messageOf(error), 1);
  }
}
