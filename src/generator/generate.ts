import { spawn } from "node:child_process";
import type { Stats } from "node:fs";
import { lstat, mkdir, open, realpath, rmdir, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { Catalog } from "../domain/catalog.js";
import { ProjectError, messageOf } from "../domain/errors.js";
import { canonicalJson, digest } from "../domain/json.js";
import { parseProfile, type Profile } from "../domain/profile.js";
import { recommend, type Recommendation } from "../domain/recommend.js";
import { renderStarter } from "../templates/index.js";
import { jsonFile, type FileMap } from "../templates/types.js";
import { applyPack, validateFiles, type TemplatePack } from "./pack.js";

export interface PreparedStarter {
  recommendation: Recommendation;
  files: FileMap;
  manifest: { path: string; bytes: number; sha256: string }[];
}
export function prepareStarter(
  profile: Profile,
  catalog: Catalog,
  pack?: TemplatePack,
): PreparedStarter {
  const recommendation = recommend(profile, catalog);
  const files = applyPack(
    renderStarter({ recommendation, catalog }),
    pack,
    recommendation,
  );
  validateFiles(files);
  const manifest = Object.keys(files)
    .sort()
    .map((path) => ({
      path,
      bytes: Buffer.byteLength(files[path] ?? ""),
      sha256: digest(files[path] ?? ""),
    }));
  files["project-maker.json"] = jsonFile({
    schemaVersion: 1,
    generatorVersion: recommendation.generatorVersion,
    profile: recommendation.profile,
    catalog: recommendation.catalog,
    recipe: recommendation.recipe,
    ...(pack ? { packDigest: digest(canonicalJson(pack)) } : {}),
    files: manifest,
  });
  validateFiles(files, true);
  return { recommendation, files, manifest };
}

interface OwnedPath {
  path: string;
  dev: number;
  ino: number;
  directory: boolean;
}
export interface GenerateOptions {
  output?: string;
  signal?: AbortSignal;
  afterWrite?: (path: string, target: string) => Promise<void> | void;
}
function sameIdentity(stat: Stats, entry: OwnedPath): boolean {
  return stat.dev === entry.dev && stat.ino === entry.ino;
}

export async function generateStarter(
  prepared: PreparedStarter,
  options: GenerateOptions = {},
): Promise<string> {
  const profile = parseProfile(prepared.recommendation.profile);
  const files = { ...prepared.files };
  validateFiles(files, true);
  let metadata: Record<string, unknown>;
  try {
    metadata = JSON.parse(files["project-maker.json"] ?? "") as Record<
      string,
      unknown
    >;
    if (
      !metadata ||
      metadata.schemaVersion !== 1 ||
      !Array.isArray(metadata.files)
    )
      throw new Error("Invalid manifest");
  } catch {
    throw new ProjectError(
      "INVALID_PREPARED_STARTER",
      "Prepared starter needs valid completion metadata.",
    );
  }
  files["project-maker.json"] = jsonFile({
    ...metadata,
    profile,
    files: Object.keys(files)
      .filter((path) => path !== "project-maker.json")
      .sort()
      .map((path) => ({
        path,
        bytes: Buffer.byteLength(files[path] ?? ""),
        sha256: digest(files[path] ?? ""),
      })),
  });
  validateFiles(files, true);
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
  const target = join(parent, profile.name);
  const owned: OwnedPath[] = [];
  const directories = new Set<string>();
  const record = (path: string, stat: Stats, directory: boolean) =>
    owned.push({ path, dev: stat.dev, ino: stat.ino, directory });
  const aborted = () => {
    if (options.signal?.aborted)
      throw new ProjectError("CANCELLED", "Generation cancelled.", 130);
  };
  try {
    aborted();
    try {
      await mkdir(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST")
        throw new ProjectError(
          "TARGET_EXISTS",
          `Destination already exists: ${target}. Choose another name or inspect the existing project; it will not be overwritten.`,
        );
      throw error;
    }
    record(target, await lstat(target), true);
    directories.add(target);
    const paths = Object.keys(files)
      .filter((path) => path !== "project-maker.json")
      .sort();
    paths.push("project-maker.json");
    for (const path of paths) {
      aborted();
      const destination = join(target, path);
      const relativeDirectory = dirname(path);
      let cursor = target;
      if (relativeDirectory !== ".")
        for (const segment of relativeDirectory.split("/")) {
          cursor = join(cursor, segment);
          if (!directories.has(cursor)) {
            await mkdir(cursor);
            record(cursor, await lstat(cursor), true);
            directories.add(cursor);
          }
        }
      const handle = await open(destination, "wx", 0o644);
      record(destination, await handle.stat(), false);
      try {
        await handle.writeFile(files[path] ?? "", "utf8");
      } finally {
        await handle.close();
      }
      await options.afterWrite?.(path, target);
    }
    aborted();
    return target;
  } catch (error) {
    const leftovers: string[] = [];
    for (const entry of [...owned].reverse()) {
      try {
        const stat = await lstat(entry.path);
        if (!sameIdentity(stat, entry)) {
          leftovers.push(entry.path);
          continue;
        }
        if (entry.directory) await rmdir(entry.path);
        else await unlink(entry.path);
      } catch (cleanupError) {
        if ((cleanupError as NodeJS.ErrnoException).code !== "ENOENT")
          leftovers.push(entry.path);
      }
    }
    if (leftovers.length)
      throw new ProjectError(
        "INCOMPLETE_CLEANUP",
        `${messageOf(error)} Unrelated or modified paths were preserved. Inspect ${target}.`,
        error instanceof ProjectError ? error.exitCode : 1,
        { leftovers },
      );
    if (error instanceof ProjectError) throw error;
    throw new ProjectError("GENERATION_FAILED", messageOf(error), 1);
  }
}

export function installDependencies(
  target: string,
  options: { silent?: boolean; signal?: AbortSignal } = {},
): Promise<void> {
  return new Promise((resolveInstall, reject) => {
    const child = spawn(
      process.platform === "win32" ? "npm.cmd" : "npm",
      ["install", "--no-fund", "--no-audit"],
      {
        cwd: target,
        stdio: options.silent ? ["ignore", "ignore", "pipe"] : "inherit",
        signal: options.signal,
        shell: process.platform === "win32",
      },
    );
    child.stderr?.resume();
    child.on("error", (error) =>
      reject(
        new ProjectError(
          "INSTALL_FAILED",
          `Starter created at ${target}, but installation failed: ${messageOf(error)}. Run npm install in that directory.`,
          1,
        ),
      ),
    );
    child.on("exit", (code) =>
      code === 0
        ? resolveInstall()
        : reject(
            new ProjectError(
              "INSTALL_FAILED",
              `Starter created at ${target}, but npm install exited ${code}. Run npm install in that directory.`,
              1,
            ),
          ),
    );
  });
}
