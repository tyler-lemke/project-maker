import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { z } from "zod";
import { ProjectError } from "../domain/errors.js";

export async function boundedDownload(
  url: string,
  signal: AbortSignal,
  limit: number,
): Promise<Buffer> {
  const response = await fetch(url, {
    credentials: "omit",
    signal,
    headers: { Accept: "application/octet-stream" },
  });
  if (!response.ok || !response.body)
    throw new ProjectError(
      "DOWNLOAD_FAILED",
      `Package download failed (HTTP ${response.status}).`,
      1,
    );
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  const reader = response.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit)
        throw new ProjectError(
          "DOWNLOAD_TOO_LARGE",
          "Package download exceeds its size limit.",
          1,
        );
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks);
}
/** Read one JSON member, never extract archive paths to disk. */
export function sdkVersions(
  tarball: Uint8Array,
  integrity: string,
): Record<string, string> {
  if (
    `sha512-${createHash("sha512").update(tarball).digest("base64")}` !==
    integrity
  )
    throw new ProjectError(
      "PACKAGE_INTEGRITY",
      "Expo package integrity does not match registry metadata.",
      1,
    );
  let tar: Buffer;
  try {
    tar = gunzipSync(tarball, { maxOutputLength: 32 * 1024 * 1024 });
  } catch {
    throw new ProjectError(
      "INVALID_PACKAGE",
      "Invalid or oversized gzip package archive.",
      1,
    );
  }
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const checksum = Number.parseInt(
      header.subarray(148, 156).toString("ascii").replace(/\0/g, "").trim(),
      8,
    );
    const actual = header.reduce(
      (sum, byte, index) => sum + (index >= 148 && index < 156 ? 32 : byte),
      0,
    );
    if (checksum !== actual)
      throw new ProjectError(
        "INVALID_PACKAGE",
        "Invalid package archive checksum.",
        1,
      );
    const name = header.subarray(0, 100).toString("utf8").split("\0")[0];
    const sizeText = header
      .subarray(124, 136)
      .toString("ascii")
      .replace(/\0/g, "")
      .trim();
    if (!/^[0-7]+$/.test(sizeText))
      throw new ProjectError(
        "INVALID_PACKAGE",
        "Invalid package archive size.",
        1,
      );
    const size = Number.parseInt(sizeText, 8);
    if (offset + 512 + size > tar.length)
      throw new ProjectError(
        "INVALID_PACKAGE",
        "Truncated package archive.",
        1,
      );
    if (name === "package/bundledNativeModules.json") {
      if (size > 1024 * 1024 || ![0, 48].includes(header[156] ?? 0))
        throw new ProjectError(
          "INVALID_SDK_GROUP",
          "SDK dependency metadata must be a bounded regular file.",
          1,
        );
      let value: unknown;
      try {
        value = JSON.parse(
          tar.subarray(offset + 512, offset + 512 + size).toString("utf8"),
        );
      } catch {
        throw new ProjectError(
          "INVALID_SDK_GROUP",
          "Malformed Expo dependency metadata.",
          1,
        );
      }
      const parsed = z.record(z.string(), z.string().max(200)).safeParse(value);
      if (!parsed.success)
        throw new ProjectError(
          "INVALID_SDK_GROUP",
          "Invalid Expo dependency group.",
          1,
        );
      return parsed.data;
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  throw new ProjectError(
    "SDK_GROUP_MISSING",
    "Expo package does not include bundledNativeModules.json.",
    1,
  );
}
