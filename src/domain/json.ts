import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { ProjectError } from "./errors.js";

export async function readJson(
  path: string,
  maxBytes = 2 * 1024 * 1024,
): Promise<unknown> {
  return (await readJsonWithDigest(path, maxBytes)).value;
}
/** Same bounded read as readJson, also returning a SHA-256 of the exact bytes. */
export async function readJsonWithDigest(
  path: string,
  maxBytes = 2 * 1024 * 1024,
): Promise<{ value: unknown; sha256: string }> {
  const handle = await open(path, "r").catch(() => {
    throw new ProjectError("READ_FAILED", `Cannot read JSON file: ${path}`);
  });
  try {
    if (!(await handle.stat()).isFile())
      throw new ProjectError("INVALID_FILE", `Expected a JSON file: ${path}`);
    const buffer = Buffer.alloc(maxBytes + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        length,
        buffer.length - length,
        null,
      );
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > maxBytes)
      throw new ProjectError(
        "INPUT_TOO_LARGE",
        `JSON input exceeds ${maxBytes} bytes: ${path}`,
      );
    const bytes = buffer.subarray(0, length);
    try {
      return {
        value: JSON.parse(bytes.toString("utf8")),
        sha256: createHash("sha256").update(bytes).digest("hex"),
      };
    } catch {
      throw new ProjectError("INVALID_JSON", `Malformed JSON: ${path}`);
    }
  } finally {
    await handle.close();
  }
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, val]) => [key, sortKeys(val)]),
    );
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}
export function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
