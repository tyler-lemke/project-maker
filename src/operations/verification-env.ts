import { lstat, readFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import { createHash } from "node:crypto";
import { ProjectError } from "../domain/errors.js";
import { LIMITS } from "./limits.js";

export const VERIFICATION_KEYS = [
  "DATABASE_URL",
  "BETTER_AUTH_URL",
  "BETTER_AUTH_SECRET",
  "CLIENT_ORIGIN",
] as const;
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[\u0000-\u001f\u007f-\u009f]/;

export interface VerificationEnv {
  /** Transient values for the live feature phase only; never persisted. */
  values: Record<string, string>;
  /** Reference metadata that may be recorded. */
  reference: { path: string; sha256: string; size: number; identity: string };
}

/**
 * Load an explicit disposable verification environment. Only the four known
 * keys are selected. A selected value that is multiline, contains any C0/C1/DEL
 * control character or exceeds 8 KiB is rejected without echoing it, so exact
 * redaction stays compatible with bounded single-line output sanitation.
 */
export async function loadVerificationEnv(
  path: string,
): Promise<VerificationEnv> {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 32768)
    throw new ProjectError(
      "INVALID_DATABASE_ENV",
      "Database environment must be a bounded regular file.",
    );
  const bytes = await readFile(path);
  const input = parseEnv(bytes.toString("utf8"));
  const values: Record<string, string> = {};
  for (const key of VERIFICATION_KEYS) {
    const value = input[key];
    if (!value) continue;
    if (
      FORBIDDEN.test(value) ||
      Buffer.byteLength(value) > LIMITS.verificationValueBytes
    )
      throw new ProjectError(
        "INVALID_VERIFICATION_VALUE",
        `The value selected for ${key} must be a single line of at most ${LIMITS.verificationValueBytes} bytes without control characters.`,
      );
    values[key] = value;
  }
  if (!values.DATABASE_URL)
    throw new ProjectError(
      "DATABASE_URL_REQUIRED",
      "The selected verification environment needs DATABASE_URL.",
    );
  return {
    values,
    reference: {
      path,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      size: bytes.length,
      // File identity at the moment it was read; a replaced file differs.
      identity: `${stat.dev}:${stat.ino}`,
    },
  };
}
