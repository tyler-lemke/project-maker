import { join } from "node:path";
import { ProjectError, messageOf } from "../domain/errors.js";
import { cacheDirectory, readRecord } from "../setup/cache.js";
import { parseArtifact, type SourceArtifact } from "../setup/contracts.js";

const ARTIFACT_LIMIT = 8 * 1024 * 1024;
const HASH = /^[a-f0-9]{64}$/;

const unavailable = (what: string): ProjectError =>
  new ProjectError(
    "ARTIFACT_UNAVAILABLE",
    `${what} is not in this cache; it may have been cleared. Nothing was recreated.`,
    1,
  );
/** Read one cached artifact record without creating or changing anything. */
export async function readArtifactRecord(
  id: string,
  cache?: string,
): Promise<SourceArtifact> {
  if (!HASH.test(id))
    throw new ProjectError(
      "INVALID_ARTIFACT",
      "An artifact is identified by its 64-character id.",
      2,
    );
  const path = join(cacheDirectory(cache), `artifact-${id}.json`);
  let raw: unknown;
  try {
    raw = await readRecord(path, ARTIFACT_LIMIT);
  } catch (error) {
    throw new ProjectError(
      "CORRUPT_ARTIFACT",
      `The artifact record cannot be read: ${messageOf(error)}`,
      1,
    );
  }
  if (raw === undefined) throw unavailable("This artifact");
  let artifact;
  try {
    artifact = parseArtifact(raw);
  } catch (error) {
    throw new ProjectError(
      "CORRUPT_ARTIFACT",
      `The artifact record is invalid: ${messageOf(error)}`,
      1,
    );
  }
  if (artifact.id !== id)
    throw new ProjectError(
      "CORRUPT_ARTIFACT",
      "The artifact record's identity does not match its file name.",
      1,
    );
  return artifact;
}
