import { createHash, randomBytes, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { ProjectError } from "../domain/errors.js";
import { runIdSchema } from "./contracts.js";

export const lockRecordSchema = z.strictObject({
  schemaVersion: z.literal(1),
  runId: runIdSchema,
  token: z.string().regex(/^[a-f0-9]{32}$/),
  pid: z.number().int().min(1),
  hostInstance: z.string().regex(/^[0-9a-f-]{36}$/),
  createdAt: z.iso.datetime(),
});
export type LockRecord = z.infer<typeof lockRecordSchema>;
const LOCK_BYTES = 4096;
export const LOCK_DIRECTORY = ".project-maker";
export const LOCK_FILE = "operation.lock";

/**
 * A random identity for this machine/user session kept in a private
 * tool-owned OS-local directory, never in the portable cache. A lock written
 * elsewhere (or after this file was lost) cannot prove its owner is gone.
 */
export async function hostInstance(): Promise<string> {
  const directory = join(
    tmpdir(),
    `project-maker-host-${process.getuid?.() ?? "local"}`,
  );
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await lstat(directory);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    (process.getuid && stat.uid !== process.getuid())
  )
    throw new ProjectError(
      "UNSAFE_HOST_IDENTITY",
      "The host identity directory must be a real directory owned by this user.",
    );
  const path = join(directory, "host-instance");
  try {
    const handle = await open(path, "wx", 0o600);
    try {
      await handle.writeFile(randomUUID());
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const file = await lstat(path);
  if (!file.isFile() || file.isSymbolicLink() || file.size !== 36)
    throw new ProjectError(
      "UNSAFE_HOST_IDENTITY",
      "Invalid host identity record.",
    );
  return (await readFile(path, "utf8")).trim();
}

export interface ProjectLock {
  readonly path: string;
  readonly record: LockRecord;
  /** Remove the lock only if it is still the exact file this operation created. */
  release(): Promise<{ released: boolean; reason?: string }>;
}

const digest = (data: Buffer): string =>
  createHash("sha256").update(data).digest("hex");

/**
 * Take the project-owned operation lease. Any existing lock, including a
 * malformed or abandoned one, is refused and left byte-for-byte untouched; a
 * lock is never broken by age and no process is ever signalled.
 */
export async function acquireProjectLock(
  project: string,
  runId: string,
): Promise<ProjectLock> {
  const root = await lstat(project).catch(() => undefined);
  if (!root?.isDirectory() || root.isSymbolicLink())
    throw new ProjectError(
      "INVALID_PROJECT",
      "The project must be a real directory.",
    );
  const directory = join(project, LOCK_DIRECTORY);
  try {
    await mkdir(directory, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const dir = await lstat(directory);
  if (!dir.isDirectory() || dir.isSymbolicLink())
    throw new ProjectError(
      "OPERATION_LOCKED",
      `${LOCK_DIRECTORY} is not a real directory; refusing to use it.`,
    );
  const path = join(directory, LOCK_FILE);
  const record: LockRecord = {
    schemaVersion: 1,
    runId,
    token: randomBytes(16).toString("hex"),
    pid: process.pid,
    hostInstance: await hostInstance(),
    createdAt: new Date().toISOString(),
  };
  const bytes = Buffer.from(JSON.stringify(record) + "\n");
  let handle;
  try {
    handle = await open(path, "wx", 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new ProjectError(
        "OPERATION_LOCKED",
        `Another operation holds, or abandoned, ${path}. It was not changed. Inspect it; source files are intact.`,
      );
    throw error;
  }
  let dev: number;
  let ino: number;
  try {
    await handle.writeFile(bytes);
    await handle.sync();
    const stat = await handle.stat();
    dev = stat.dev;
    ino = stat.ino;
  } finally {
    await handle.close();
  }
  const sha = digest(bytes);
  return {
    path,
    record,
    async release() {
      const current = await lstat(path).catch(() => undefined);
      if (!current)
        return { released: false, reason: "The lock is already gone." };
      if (
        !current.isFile() ||
        current.isSymbolicLink() ||
        current.nlink !== 1 ||
        current.dev !== dev ||
        current.ino !== ino ||
        current.size > LOCK_BYTES
      )
        return {
          released: false,
          reason: "The lock was replaced; the replacement was preserved.",
        };
      const data = await readFile(path).catch(() => Buffer.alloc(0));
      if (digest(data) !== sha)
        return {
          released: false,
          reason: "The lock content changed; it was preserved.",
        };
      await unlink(path);
      // The reserved directory is removed only when empty.
      await rmdir(directory).catch(() => undefined);
      return { released: true };
    },
  };
}

/** What a read-only look at a project's lock found. Nothing is created or changed. */
export type LockInspection =
  | { state: "absent" }
  | { state: "unsafe"; reason: string }
  | {
      state: "present";
      /** Absent when the file is malformed; its bytes are still never changed. */
      record?: LockRecord;
      problems: string[];
      /** Identity of the exact file seen, for a later compare-before-release. */
      identity: { dev: number; ino: number; size: number; sha256: string };
    };
export type OwnerProof =
  | { proof: "absent-owner" }
  | { proof: "blocked"; code: string; message: string };

/** The host-instance record, read without ever creating it. */
export async function readHostInstance(): Promise<string | undefined> {
  const path = join(
    tmpdir(),
    `project-maker-host-${process.getuid?.() ?? "local"}`,
    "host-instance",
  );
  const stat = await lstat(path).catch(() => undefined);
  if (!stat?.isFile() || stat.isSymbolicLink() || stat.size !== 36)
    return undefined;
  return (await readFile(path, "utf8")).trim();
}

export async function inspectLock(project: string): Promise<LockInspection> {
  const directory = join(project, LOCK_DIRECTORY);
  const dir = await lstat(directory).catch(() => undefined);
  if (!dir) return { state: "absent" };
  if (!dir.isDirectory() || dir.isSymbolicLink())
    return {
      state: "unsafe",
      reason: `${LOCK_DIRECTORY} is not a real directory.`,
    };
  const path = join(directory, LOCK_FILE);
  const stat = await lstat(path).catch(() => undefined);
  if (!stat) return { state: "absent" };
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)
    return {
      state: "unsafe",
      reason: "The lock is not a regular, unlinked file.",
    };
  if (stat.size > LOCK_BYTES)
    return {
      state: "unsafe",
      reason: "The lock is larger than any valid lock.",
    };
  const data = await readFile(path);
  const problems: string[] = [];
  let record: LockRecord | undefined;
  try {
    const parsed = lockRecordSchema.safeParse(
      JSON.parse(data.toString("utf8")),
    );
    if (parsed.success) record = parsed.data;
    else problems.push("The lock record is not a valid lock.");
  } catch {
    problems.push("The lock record is not valid JSON.");
  }
  return {
    state: "present",
    ...(record ? { record } : {}),
    problems,
    identity: {
      dev: stat.dev,
      ino: stat.ino,
      size: stat.size,
      sha256: digest(data),
    },
  };
}

/**
 * Same-host proof that the recorded owner is gone. The zero-signal probe is
 * read-only and nothing here ever signals or kills a process. Any ambiguity
 * (another host, a missing identity record, a live or unknowable PID, this
 * very process) blocks release.
 */
export async function ownerProof(record: LockRecord): Promise<OwnerProof> {
  const blocked = (code: string, message: string): OwnerProof => ({
    proof: "blocked",
    code,
    message,
  });
  const here = await readHostInstance();
  if (!here)
    return blocked(
      "HOST_IDENTITY_UNAVAILABLE",
      "This machine's identity record is missing, so ownership cannot be proven. The lock was left in place.",
    );
  if (record.hostInstance !== here)
    return blocked(
      "FOREIGN_HOST",
      "The lock was written by another host or session identity. The lock was left in place.",
    );
  if (record.pid === process.pid)
    return blocked("OWNER_ALIVE", "The lock belongs to this running process.");
  try {
    process.kill(record.pid, 0);
    return blocked(
      "OWNER_ALIVE",
      `Process ${record.pid} is still running (or the id was reused). It is never signalled.`,
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return { proof: "absent-owner" };
    return blocked(
      "OWNER_UNKNOWN",
      `Whether process ${record.pid} exists could not be determined (${code ?? "unknown"}). The lock was left in place.`,
    );
  }
}

/**
 * Remove an abandoned lock only when the owner is provably gone and the file
 * is still exactly the one that was inspected. A replacement, a link or any
 * changed byte preserves it.
 */
export async function releaseAbandonedLock(
  project: string,
  expected: { sha256: string; dev: number; ino: number },
): Promise<{ released: boolean; code?: string; reason?: string }> {
  const seen = await inspectLock(project);
  if (seen.state === "absent")
    return { released: false, code: "NO_LOCK", reason: "There is no lock." };
  if (seen.state === "unsafe")
    return { released: false, code: "UNSAFE_LOCK", reason: seen.reason };
  if (!seen.record)
    return {
      released: false,
      code: "LOCK_UNREADABLE",
      reason: `${seen.problems.join(" ")} A lock without a valid owner record is never removed automatically.`,
    };
  if (
    seen.identity.sha256 !== expected.sha256 ||
    seen.identity.dev !== expected.dev ||
    seen.identity.ino !== expected.ino
  )
    return {
      released: false,
      code: "LOCK_CHANGED",
      reason: "The lock changed since it was inspected; it was preserved.",
    };
  const proof = await ownerProof(seen.record);
  if (proof.proof === "blocked")
    return { released: false, code: proof.code, reason: proof.message };
  const path = join(project, LOCK_DIRECTORY, LOCK_FILE);
  // Compare the opened handle with the path immediately before removing it.
  const handle = await open(path, "r").catch(() => undefined);
  if (!handle)
    return {
      released: false,
      code: "LOCK_CHANGED",
      reason: "The lock vanished.",
    };
  try {
    const opened = await handle.stat();
    const current = await lstat(path).catch(() => undefined);
    const bytes = await handle.readFile();
    if (
      !current ||
      !current.isFile() ||
      current.isSymbolicLink() ||
      current.nlink !== 1 ||
      current.dev !== opened.dev ||
      current.ino !== opened.ino ||
      opened.dev !== expected.dev ||
      opened.ino !== expected.ino ||
      digest(bytes) !== expected.sha256
    )
      return {
        released: false,
        code: "LOCK_CHANGED",
        reason:
          "The lock was replaced or changed; the replacement was preserved.",
      };
    await unlink(path);
  } finally {
    await handle.close();
  }
  await rmdir(join(project, LOCK_DIRECTORY)).catch(() => undefined);
  return { released: true };
}
