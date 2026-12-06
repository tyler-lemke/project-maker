import { createHash } from "node:crypto";
import { lstat, open } from "node:fs/promises";
import { parseCatalog } from "../domain/catalog.js";
import { ProjectError } from "../domain/errors.js";
import { parseRequirements } from "../domain/intent.js";
import { parsePolicy } from "../domain/policy.js";
import { recommend } from "../domain/recommend.js";
import { parsePack } from "../generator/pack.js";
import { parseSnapshot } from "../setup/contracts.js";
import {
  loadVerificationEnv,
  type VerificationEnv,
} from "../operations/verification-env.js";
import {
  MAX_POLICIES,
  type DraftEdit,
  type InputRef,
  type IntentDraft,
} from "./intent.js";

export const inputKinds = [
  "catalog",
  "policy",
  "requirements",
  "pack",
  "snapshot",
  "databaseEnv",
] as const;
export type InputKind = (typeof inputKinds)[number];
/** Size bounds per kind; larger inputs are refused before parsing. */
export const INPUT_LIMITS: Record<InputKind, number> = {
  catalog: 2 * 1024 * 1024,
  policy: 256 * 1024,
  requirements: 64 * 1024,
  pack: 8 * 1024 * 1024,
  snapshot: 8 * 1024 * 1024,
  databaseEnv: 32 * 1024,
};
const MAX_PATH = 4096;

/** Read one bounded regular file, refusing links, directories and oversized input. */
export async function readBoundedFile(
  path: string,
  maxBytes: number,
): Promise<{ bytes: Buffer; sha256: string }> {
  if (!path || path.length > MAX_PATH || path.includes("\0"))
    throw new ProjectError(
      "INVALID_PATH",
      "Enter a file path (at most 4096 characters).",
    );
  const stat = await lstat(path).catch(() => {
    throw new ProjectError("READ_FAILED", `Cannot read ${path}.`);
  });
  if (!stat.isFile() || stat.isSymbolicLink())
    throw new ProjectError("INVALID_FILE", `${path} is not a regular file.`);
  if (stat.size > maxBytes)
    throw new ProjectError(
      "INPUT_TOO_LARGE",
      `${path} exceeds ${maxBytes} bytes.`,
    );
  const handle = await open(path, "r").catch(() => {
    throw new ProjectError("READ_FAILED", `Cannot read ${path}.`);
  });
  try {
    const opened = await handle.stat();
    if (opened.dev !== stat.dev || opened.ino !== stat.ino)
      throw new ProjectError("INVALID_FILE", `${path} changed while opening.`);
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
        `${path} exceeds ${maxBytes} bytes.`,
      );
    const bytes = buffer.subarray(0, length);
    return { bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
  } finally {
    await handle.close();
  }
}
const parseJson = (bytes: Buffer, path: string): unknown => {
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new ProjectError("INVALID_JSON", `Malformed JSON: ${path}`);
  }
};

export interface LoadResult {
  kind: InputKind;
  ref: InputRef;
  /** Applied to the draft as one committed edit. */
  edit: DraftEdit;
  /** Short, display-safe description of what was loaded. */
  summary: string;
}

/**
 * Explicit, bounded load of one local input against the current draft. It
 * validates through the existing parsers and returns an edit; nothing is
 * applied here, so a failure leaves the previous validated input untouched.
 */
export async function loadInput(
  kind: InputKind,
  path: string,
  draft: IntentDraft,
): Promise<LoadResult> {
  if (kind === "databaseEnv") {
    const env: VerificationEnv = await loadVerificationEnv(path);
    // Values are discarded immediately; only reference metadata survives.
    return {
      kind,
      ref: env.reference,
      edit: {
        execution: { databaseEnv: path },
        provenance: { verificationEnv: env.reference },
      },
      summary: `${Object.keys(env.values).length} selected keys; values are not shown`,
    };
  }
  const { bytes, sha256 } = await readBoundedFile(path, INPUT_LIMITS[kind]);
  const json = parseJson(bytes, path);
  switch (kind) {
    case "catalog": {
      const catalog = parseCatalog(json);
      // Same capability check as `catalog validate`.
      recommend(catalog.defaultProfile, catalog);
      for (const preset of catalog.presets)
        recommend({ ...catalog.defaultProfile, ...preset.profile }, catalog);
      const ref = { path, sha256, id: catalog.id };
      return {
        kind,
        ref,
        edit: { catalog, provenance: { catalog: ref } },
        summary: `${catalog.title} · ${catalog.rules.length} rules`,
      };
    }
    case "policy": {
      const policy = parsePolicy(json);
      if (draft.policies.some((p) => p.id === policy.id))
        throw new ProjectError(
          "DUPLICATE_POLICY",
          `Policy ${policy.id} is already loaded.`,
        );
      if (draft.policies.length >= MAX_POLICIES)
        throw new ProjectError(
          "TOO_MANY_POLICIES",
          `At most ${MAX_POLICIES} policy packs may be composed.`,
        );
      const ref = { path, sha256, id: policy.id };
      return {
        kind,
        ref,
        edit: {
          policies: [...draft.policies, policy],
          provenance: { policies: [...draft.provenance.policies, ref] },
        },
        summary: `policy ${policy.id}`,
      };
    }
    case "requirements": {
      // Overlays the current requested requirements, like --requirements.
      const requirements = parseRequirements({
        ...draft.requirements,
        ...(json as object),
      });
      const ref = { path, sha256 };
      return {
        kind,
        ref,
        edit: { requirements, provenance: { requirements: ref } },
        summary: "requirements overlay",
      };
    }
    case "pack": {
      const pack = parsePack(json);
      const ref = { path, sha256 };
      return {
        kind,
        ref,
        edit: { pack, provenance: { pack: ref } },
        summary: `${pack.files.length} files for ${pack.recipe}`,
      };
    }
    case "snapshot": {
      const snapshot = parseSnapshot(json);
      const ref = { path, sha256, id: snapshot.id };
      return {
        kind,
        ref,
        edit: { snapshot, provenance: { snapshot: ref } },
        summary: `${snapshot.verification} snapshot ${snapshot.id.slice(0, 12)}`,
      };
    }
  }
}

/** Clear one loaded input. Clearing the catalog restores the supplied default. */
export function clearInput(
  kind: Exclude<InputKind, "policy">,
  draft: IntentDraft,
  defaultCatalog: IntentDraft["catalog"],
): DraftEdit {
  switch (kind) {
    case "catalog":
      return { catalog: defaultCatalog, provenance: { catalog: undefined } };
    case "requirements":
      return { provenance: { requirements: undefined } };
    case "pack":
      return { pack: null, provenance: { pack: undefined } };
    case "snapshot":
      return { snapshot: null, provenance: { snapshot: undefined } };
    case "databaseEnv":
      return {
        execution: { databaseEnv: undefined },
        provenance: { verificationEnv: undefined },
      };
  }
  void draft;
}
export function removePolicy(
  draft: IntentDraft,
  index: number,
): DraftEdit | undefined {
  if (index < 0 || index >= draft.policies.length) return undefined;
  return {
    policies: draft.policies.filter((_, i) => i !== index),
    provenance: {
      policies: draft.provenance.policies.filter((_, i) => i !== index),
    },
  };
}
/** Move a policy earlier (-1) or later (+1); order is significant. */
export function movePolicy(
  draft: IntentDraft,
  index: number,
  delta: -1 | 1,
): DraftEdit | undefined {
  const target = index + delta;
  if (
    index < 0 ||
    index >= draft.policies.length ||
    target < 0 ||
    target >= draft.policies.length
  )
    return undefined;
  const swap = <T>(items: readonly T[]) => {
    const copy = [...items];
    [copy[index], copy[target]] = [copy[target]!, copy[index]!];
    return copy;
  };
  return {
    policies: swap(draft.policies),
    provenance: { policies: swap(draft.provenance.policies) },
  };
}
