import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDraft, type DraftSources } from "../src/application/intent.js";
import { loadCatalog } from "../src/domain/catalog.js";
import { parsePolicy } from "../src/domain/policy.js";

export const catalog = await loadCatalog();
export const draftOf = (sources: Partial<DraftSources> = {}) =>
  createDraft({ catalog, ...sources });
export const teamPolicy = (rules: Record<string, unknown>, id = "team") =>
  parsePolicy({ schemaVersion: 1, id, ...rules });
export async function scratch(
  files: Record<string, unknown> = {},
): Promise<{ root: string; path: (name: string) => string }> {
  const root = await mkdtemp(join(tmpdir(), "pm-application-"));
  for (const [name, value] of Object.entries(files))
    await writeFile(join(root, name), JSON.stringify(value));
  return { root, path: (name) => join(root, name) };
}
