import { z } from "zod";
import { ProjectError } from "../domain/errors.js";
import { readJson } from "../domain/json.js";
import { titleOf } from "../domain/profile.js";
import type { Recommendation } from "../domain/recommend.js";
import type { FileMap } from "../templates/types.js";

const recipes = [
  "web-next",
  "web-thin",
  "web-modular",
  "web-services",
  "api-thin",
  "api-modular",
  "api-services",
  "static-react",
  "mobile-expo",
  "cli-typescript",
  "extension-wxt",
  "desktop-tauri",
] as const;
export const packSchema = z.strictObject({
  schemaVersion: z.literal(1),
  recipe: z.enum(recipes),
  files: z
    .array(
      z.strictObject({
        path: z.string().min(1).max(240),
        content: z.string().max(1024 * 1024),
      }),
    )
    .min(1)
    .max(200),
});
export type TemplatePack = z.infer<typeof packSchema>;
export async function loadPack(path: string): Promise<TemplatePack> {
  return parsePack(await readJson(path));
}
export function parsePack(input: unknown): TemplatePack {
  const parsed = packSchema.safeParse(input);
  if (!parsed.success)
    throw new ProjectError(
      "INVALID_PACK",
      "Template pack is invalid.",
      2,
      parsed.error.issues,
    );
  const names = parsed.data.files.map((file) => file.path.toLowerCase());
  if (new Set(names).size !== names.length)
    throw new ProjectError(
      "DUPLICATE_PATH",
      "Template pack contains duplicate paths.",
    );
  validateFiles(
    Object.fromEntries(
      parsed.data.files.map((file) => [file.path, file.content]),
    ),
  );
  return parsed.data;
}

export function validateFiles(files: FileMap, allowManifest = false): void {
  const entries = Object.entries(files);
  validatePaths(Object.keys(files), allowManifest);
  let bytes = 0;
  for (const [path, content] of entries) {
    const length = Buffer.byteLength(content, "utf8");
    if (length > 1024 * 1024)
      throw new ProjectError(
        "FILE_TOO_LARGE",
        `Generated file exceeds 1 MiB: ${path}`,
      );
    bytes += length;
  }
  if (bytes > 8 * 1024 * 1024)
    throw new ProjectError(
      "OUTPUT_TOO_LARGE",
      "Generated output exceeds 8 MiB.",
    );
}
export function validatePaths(
  names: string[],
  allowManifest = false,
  maxFiles = 500,
): void {
  if (names.length > maxFiles)
    throw new ProjectError(
      "TOO_MANY_FILES",
      `Starter exceeds ${maxFiles} files.`,
    );
  const paths = new Set<string>();
  for (const path of names) {
    const segments = path.split("/");
    if (
      !path ||
      path.length > 240 ||
      /[\\:]/.test(path) ||
      Array.from(path).some(
        (character) =>
          character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
      ) ||
      path.startsWith("/") ||
      segments.some(
        (part) =>
          (/^\.env(?:$|\.)/i.test(part) &&
            ![".env.example", ".env.sample"].includes(part.toLowerCase())) ||
          [".npmrc", ".netrc", "credentials"].includes(part.toLowerCase()) ||
          !part ||
          part === "." ||
          part === ".." ||
          /[. ]$/.test(part) ||
          /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part) ||
          [
            ".git",
            ".beads",
            "node_modules",
            ".project-maker",
            ".aws",
            ".ssh",
            ".claude",
            ".codex",
            ".agents",
          ].includes(part.toLowerCase()),
      )
    )
      throw new ProjectError(
        "UNSAFE_PATH",
        `Unsafe generated path: ${JSON.stringify(path)}`,
      );
    const lower = path.toLowerCase();
    if (
      !allowManifest &&
      ["project-maker.json", "project-maker.state.json"].includes(lower)
    )
      throw new ProjectError(
        "RESERVED_PATH",
        `${path} is reserved for Project Maker metadata.`,
      );
    if (paths.has(lower))
      throw new ProjectError(
        "DUPLICATE_PATH",
        `Case-insensitive duplicate path: ${path}`,
      );
    paths.add(lower);
  }
  for (const path of paths) {
    const segments = path.split("/");
    for (let i = 1; i < segments.length; i++)
      if (paths.has(segments.slice(0, i).join("/")))
        throw new ProjectError(
          "PATH_CONFLICT",
          `A file is also used as a directory: ${path}`,
        );
  }
}

export function applyPack(
  files: FileMap,
  pack: TemplatePack | undefined,
  rec: Recommendation,
): FileMap {
  if (!pack) return files;
  if (pack.recipe !== rec.recipe)
    throw new ProjectError(
      "PACK_RECIPE_MISMATCH",
      `Pack recipe ${pack.recipe} does not match selected recipe ${rec.recipe}.`,
    );
  const overlay = Object.assign(Object.create(null) as FileMap, files);
  for (const file of pack.files) {
    const content = file.content.replace(
      /{{\s*([A-Za-z][A-Za-z0-9]*)\s*}}/g,
      (_match, token: string) => {
        if (token === "projectName") return rec.profile.name;
        if (token === "projectTitle") return titleOf(rec.profile.name);
        throw new ProjectError(
          "UNKNOWN_TOKEN",
          `Unknown template token: ${token}`,
        );
      },
    );
    overlay[file.path] = content;
  }
  validateFiles(overlay);
  return overlay;
}
