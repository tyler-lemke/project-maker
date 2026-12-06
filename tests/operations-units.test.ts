import { randomUUID } from "node:crypto";
import {
  appendFile,
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  operationEventSchema,
  type OperationIntent,
} from "../src/operations/contracts.js";
import { readRun, RunJournal } from "../src/operations/journal.js";
import { LIMITS } from "../src/operations/limits.js";
import { acquireProjectLock } from "../src/operations/lock.js";
import {
  LineRing,
  LineSanitizer,
  redactDeep,
  sanitizeLine,
  terminalSafe,
} from "../src/operations/sanitize.js";
import { loadVerificationEnv } from "../src/operations/verification-env.js";

const tmp = (name: string) => mkdtemp(join(tmpdir(), `pm-${name}-`));
const runtime = {
  node: "24.0.0",
  npm: "11.0.0",
  platform: "linux",
  arch: "x64",
};

describe("line sanitizer", () => {
  const collect = (secrets: string[] = [], maxLineBytes?: number) => {
    const lines: string[] = [];
    let dropped = 0;
    const sanitizer = new LineSanitizer({
      secrets,
      ...(maxLineBytes ? { maxLineBytes } : {}),
      emit: (l) => lines.push(l),
      onDropped: () => dropped++,
    });
    return { sanitizer, lines, dropped: () => dropped };
  };
  it("emits only complete lines and removes control sequences split across chunks", () => {
    const { sanitizer, lines } = collect();
    // CSI split mid-sequence, OSC title split mid-sequence, bell and C1.
    for (const part of [
      "red \u001b[3",
      "1mtext\u001b]0;ti",
      "tle\u0007 ok\u0085\r\n",
      "next\r",
      "\nlast",
    ])
      sanitizer.write(Buffer.from(part));
    expect(lines).toEqual(["red text ok", "next"]);
    sanitizer.end();
    expect(lines).toEqual(["red text ok", "next", "last"]);
    for (const line of lines)
      // eslint-disable-next-line no-control-regex
      expect(line).not.toMatch(/[\u0000-\u0008\u001b\u007f-\u009f]/);
  });
  it("decodes UTF-8 characters split across chunk boundaries", () => {
    const { sanitizer, lines } = collect();
    const bytes = Buffer.from("héllo ✓ wörld\n");
    for (let i = 0; i < bytes.length; i++)
      sanitizer.write(bytes.subarray(i, i + 1));
    expect(lines).toEqual(["héllo ✓ wörld"]);
  });
  it("redacts supplied secrets and credentials even when split across chunks or interleaved with escapes", () => {
    const secret = "s3cr3t-Value-42";
    const { sanitizer, lines } = collect([secret]);
    for (const part of [
      "db=s3cr",
      "3t-Va",
      "lue-42 and s3\u001b[0mcr3t-Value-42 ",
      "https://user:hunter2@host/x\n",
      "token: abc123\n",
    ])
      sanitizer.write(part);
    sanitizer.end();
    const all = lines.join("\n");
    expect(all).not.toContain(secret);
    expect(all).not.toContain("hunter2");
    expect(all).not.toContain("abc123");
    expect(all).toContain("[redacted]");
  });
  it("drops an overlong line whole at the exact boundary and never streams a raw prefix", () => {
    const { sanitizer, lines, dropped } = collect([], 16);
    sanitizer.write("0123456789abcdef\n"); // exactly the limit: kept
    sanitizer.write("0123456789abcdefg"); // one over: dropped
    sanitizer.write("rest of the long line\nshort\n");
    sanitizer.end();
    expect(lines).toEqual([
      "0123456789abcdef",
      "[line dropped: longer than 16 bytes]",
      "short",
    ]);
    expect(dropped()).toBe(1);
    expect(lines.join("")).not.toContain("0123456789abcdefg");
  });
  it("bounds the display ring and counts what it discarded", () => {
    const ring = new LineRing(100);
    for (let i = 0; i < 50; i++) ring.push(`line number ${i}`);
    expect(ring.size).toBeLessThanOrEqual(100);
    expect(ring.lines.at(-1)).toBe("line number 49");
    expect(ring.discardedLines + ring.lines.length).toBe(50);
    expect(LIMITS.uiRingBytes).toBe(256 * 1024);
  });
  it("labels display text that had controls removed and redacts shapes deeply", () => {
    expect(terminalSafe("a\u001b[31mb\u0000c\td")).toEqual({
      text: "abc  d",
      changed: true,
    });
    expect(terminalSafe("plain").changed).toBe(false);
    expect(sanitizeLine("x\u001b]8;;http://e\u0007y", [])).toBe("xy");
    expect(
      redactDeep({ a: ["x-SECRET-y", { b: "SECRET" }], n: 3 }, ["SECRET"]),
    ).toEqual({
      a: ["x-[redacted]-y", { b: "[redacted]" }],
      n: 3,
    });
  });
});

describe("run journal", () => {
  const intent = (runId: string): OperationIntent => ({
    schemaVersion: 1,
    kind: "operation-intent",
    variant: "export",
    runId,
    createdAt: new Date().toISOString(),
    artifactId: "a".repeat(64),
    destination: "/tmp/out",
  });
  const started = {
    type: "operation.started",
    kind: "export",
    runtime,
  } as const;
  it("creates a private run directory exclusively and never overwrites a record", async () => {
    const cache = await tmp("journal");
    const runId = randomUUID();
    const journal = await RunJournal.create({
      cache,
      runId,
      intent: intent(runId),
    });
    if (process.platform !== "win32") {
      expect((await stat(journal.directory)).mode & 0o777).toBe(0o700);
      for (const name of ["intent.json", "events.ndjson", "operation.log"])
        expect((await stat(join(journal.directory, name))).mode & 0o777).toBe(
          0o600,
        );
    }
    await expect(
      RunJournal.create({ cache, runId, intent: intent(runId) }),
    ).rejects.toMatchObject({ code: "EEXIST" });
    await journal.writeResult({
      schemaVersion: 1,
      kind: "operation-result",
      variant: "export",
      runId,
      finishedAt: new Date().toISOString(),
      cancelled: false,
      status: {
        source: "published",
        install: "not-requested",
        verification: "not-requested",
      },
      retained: [],
      warnings: [],
    });
    await expect(journal.writeResult({} as never)).rejects.toThrow();
    await journal.close();
  });
  it("refuses a symlinked runs directory", async () => {
    const cache = await tmp("journal-link");
    const elsewhere = await tmp("journal-elsewhere");
    await symlink(elsewhere, join(cache, "runs"));
    const runId = randomUUID();
    await expect(
      RunJournal.create({ cache, runId, intent: intent(runId) }),
    ).rejects.toMatchObject({ code: "UNSAFE_CACHE" });
    expect(await readdir(elsewhere)).toEqual([]);
  });
  it("records ordered, validated events and reads them back", async () => {
    const cache = await tmp("journal-read");
    const runId = randomUUID();
    const journal = await RunJournal.create({
      cache,
      runId,
      intent: intent(runId),
    });
    await journal.append(started, 1);
    await journal.append(
      {
        type: "artifact.exported",
        destination: "/tmp/out",
        artifactId: "a".repeat(64),
      },
      5,
    );
    await expect(journal.append(started, 5)).rejects.toThrow(/increase/);
    await journal.close();
    const record = await readRun(cache, runId);
    expect(record.problems).toEqual([]);
    expect(record.events.map((e) => [e.sequence, e.type])).toEqual([
      [1, "operation.started"],
      [5, "artifact.exported"],
    ]);
    expect(record.lastBoundary?.type).toBe("artifact.exported");
    expect(record.auditGap).toBe(false);
  });
  it("keeps earlier history when a trailing line is incomplete and never infers success from a start", async () => {
    const cache = await tmp("journal-tail");
    const runId = randomUUID();
    const journal = await RunJournal.create({
      cache,
      runId,
      intent: intent(runId),
    });
    await journal.append(started, 1);
    await journal.append(
      { type: "phase.started", phaseId: "install", label: "Install" },
      2,
    );
    await journal.close();
    await appendFile(
      join(journal.directory, "events.ndjson"),
      '{"schemaVersion":1,"runId":"x"',
    );
    const record = await readRun(cache, runId);
    expect(record.events).toHaveLength(2);
    expect(record.incompleteTail).toBeGreaterThan(10);
    expect(record.lastBoundary).toMatchObject({
      type: "phase.started",
      phaseId: "install",
    });
    expect(record.events.some((e) => e.type === "phase.finished")).toBe(false);
    expect(record.result).toBeUndefined();
  });
  it("stops at the first invalid, foreign or out-of-order record and reports a missing closing event", async () => {
    const cache = await tmp("journal-bad");
    const runId = randomUUID();
    const journal = await RunJournal.create({
      cache,
      runId,
      intent: intent(runId),
    });
    await journal.append(started, 3);
    await journal.close();
    const good = JSON.stringify(
      operationEventSchema.parse({
        schemaVersion: 1,
        runId,
        sequence: 2,
        observedAt: new Date().toISOString(),
        ...started,
      }),
    );
    await appendFile(join(journal.directory, "events.ndjson"), good + "\n");
    const record = await readRun(cache, runId);
    expect(record.events).toHaveLength(1);
    expect(record.problems).toEqual(["event line 2 is invalid"]);
    const other = randomUUID();
    const foreign = await RunJournal.create({
      cache,
      runId: other,
      intent: intent(other),
    });
    await foreign.close();
    await writeFile(
      join(foreign.directory, "events.ndjson"),
      JSON.stringify({ ...JSON.parse(good), runId }) + "\n",
    );
    expect((await readRun(cache, other)).problems).toEqual([
      "event line 1 is invalid",
    ]);
  });
  it("treats an unknown newer schema as inspectable but unsupported, and flags a result without its closing event", async () => {
    const cache = await tmp("journal-version");
    const runId = randomUUID();
    const journal = await RunJournal.create({
      cache,
      runId,
      intent: intent(runId),
    });
    await journal.close();
    await unlink(join(journal.directory, "intent.json"));
    await writeFile(
      join(journal.directory, "intent.json"),
      JSON.stringify({ schemaVersion: 9, kind: "future" }),
    );
    expect((await readRun(cache, runId)).supported).toBe(false);
    const gap = randomUUID();
    const j2 = await RunJournal.create({
      cache,
      runId: gap,
      intent: intent(gap),
    });
    await j2.writeResult({
      schemaVersion: 1,
      kind: "operation-result",
      variant: "export",
      runId: gap,
      finishedAt: new Date().toISOString(),
      cancelled: false,
      status: {
        source: "published",
        install: "not-requested",
        verification: "not-requested",
      },
      retained: [],
      warnings: [],
    });
    await j2.close();
    expect((await readRun(cache, gap)).auditGap).toBe(true);
  });
  it("fails required writes after a real descriptor failure and blocks later boundaries", async () => {
    const cache = await tmp("journal-fail");
    const runId = randomUUID();
    const journal = await RunJournal.create({
      cache,
      runId,
      intent: intent(runId),
    });
    await journal.append(started, 1);
    // A genuinely closed descriptor: the next append fails for real.
    await (
      journal as unknown as { events: { close(): Promise<void> } }
    ).events.close();
    await expect(
      journal.append(
        { type: "phase.started", phaseId: "install", label: "x" },
        2,
      ),
    ).rejects.toBeDefined();
    expect(journal.failed).toBeDefined();
    await expect(journal.append(started, 3)).rejects.toBeDefined();
    await journal.close();
  });
  it("reserves structural capacity and bounds the persisted log without failing the operation", async () => {
    const cache = await tmp("journal-budget");
    const runId = randomUUID();
    const journal = await RunJournal.create({
      cache,
      runId,
      intent: intent(runId),
      budget: { records: 6, reserved: 2 },
    });
    const warn = {
      type: "operation.warning",
      code: "line-dropped",
      detail: "x",
    } as const;
    const results = [];
    for (let i = 1; i <= 6; i++) results.push(await journal.append(warn, i));
    // Non-structural records stop four records in; the reserve remains.
    expect(results.map(Boolean)).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
    ]);
    await journal.append(started, 7);
    await journal.append(
      { type: "operation.cancelling", origin: "user", status: "requested" },
      8,
    );
    await expect(journal.append(started, 9)).rejects.toMatchObject({
      code: "JOURNAL_FAILED",
    });
    const line = "x".repeat(LIMITS.lineBytes);
    let truncatedAt = -1;
    for (let i = 0; i < 700 && truncatedAt < 0; i++) {
      const outcome = await journal.writeLog("install", "stdout", line);
      if (outcome.truncatedNow) truncatedAt = i;
    }
    expect(truncatedAt).toBeGreaterThan(400);
    expect(journal.truncated).toBe(true);
    expect((await journal.writeLog("install", "stdout", "more")).written).toBe(
      false,
    );
    await journal.close();
    expect(
      (await stat(join(journal.directory, "operation.log"))).size,
    ).toBeLessThanOrEqual(LIMITS.operationLogBytes + 200);
  });
});

describe("project operation lock", () => {
  it("creates one exclusive private lock, refuses a second without touching it, and releases only its own file", async () => {
    const project = await tmp("lock");
    const first = await acquireProjectLock(project, randomUUID());
    const original = await readFile(first.path);
    if (process.platform !== "win32")
      expect((await stat(first.path)).mode & 0o777).toBe(0o600);
    await expect(
      acquireProjectLock(project, randomUUID()),
    ).rejects.toMatchObject({ code: "OPERATION_LOCKED" });
    expect(await readFile(first.path)).toEqual(original);
    expect(await first.release()).toEqual({ released: true });
    expect(
      await lstat(join(project, ".project-maker")).catch(() => undefined),
    ).toBeUndefined();
  });
  it("preserves a replacement, linked or malformed lock instead of deleting it", async () => {
    const project = await tmp("lock-replace");
    const mine = await acquireProjectLock(project, randomUUID());
    await unlink(mine.path);
    await writeFile(mine.path, "someone else's lock");
    const outcome = await mine.release();
    expect(outcome.released).toBe(false);
    expect(await readFile(mine.path, "utf8")).toBe("someone else's lock");
    // A malformed pre-existing lock also blocks and survives.
    const other = await tmp("lock-malformed");
    await mkdir(join(other, ".project-maker"));
    await writeFile(
      join(other, ".project-maker", "operation.lock"),
      "{not json",
    );
    await expect(acquireProjectLock(other, randomUUID())).rejects.toMatchObject(
      { code: "OPERATION_LOCKED" },
    );
    expect(
      await readFile(join(other, ".project-maker", "operation.lock"), "utf8"),
    ).toBe("{not json");
    // The reserved directory must be real.
    const linked = await tmp("lock-linked");
    await symlink(await tmp("lock-target"), join(linked, ".project-maker"));
    await expect(
      acquireProjectLock(linked, randomUUID()),
    ).rejects.toMatchObject({ code: "OPERATION_LOCKED" });
    await expect(
      acquireProjectLock(join(linked, "missing"), randomUUID()),
    ).rejects.toMatchObject({ code: "INVALID_PROJECT" });
  });
});

describe("verification environment", () => {
  const write = async (text: string) => {
    const path = join(await tmp("env"), "db.env");
    await writeFile(path, text);
    return path;
  };
  it("selects only known keys and records a reference, not values", async () => {
    const path = await write(
      "DATABASE_URL=postgres://u:p@localhost/db\nOTHER=ignored\nBETTER_AUTH_SECRET=abc\n",
    );
    const env = await loadVerificationEnv(path);
    expect(Object.keys(env.values).sort()).toEqual([
      "BETTER_AUTH_SECRET",
      "DATABASE_URL",
    ]);
    expect(env.reference.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(env.reference)).not.toContain("postgres://");
  });
  it.each([
    [
      "a newline inside a quoted value",
      'DATABASE_URL="postgres://localhost/db"\nBETTER_AUTH_SECRET="line1\nline2"\n',
    ],
    [
      "an escape character",
      'DATABASE_URL=postgres://localhost/db\nBETTER_AUTH_SECRET="a\u001b[31mb"\n',
    ],
    [
      "a NUL byte",
      "DATABASE_URL=postgres://localhost/db\nBETTER_AUTH_SECRET=a\u0000b\n",
    ],
    [
      "a C1 control",
      "DATABASE_URL=postgres://localhost/db\nBETTER_AUTH_SECRET=a\u0085b\n",
    ],
    [
      "a tab",
      'DATABASE_URL=postgres://localhost/db\nBETTER_AUTH_SECRET="a\tb"\n',
    ],
    [
      "a value over 8 KiB",
      `DATABASE_URL=postgres://localhost/db\nBETTER_AUTH_SECRET=${"x".repeat(8193)}\n`,
    ],
  ])("rejects %s without echoing it", async (_name, text) => {
    const error = await loadVerificationEnv(await write(text)).catch(
      (e: Error) => e,
    );
    expect(error).toMatchObject({ code: "INVALID_VERIFICATION_VALUE" });
    // eslint-disable-next-line no-control-regex
    expect((error as Error).message).not.toMatch(/line1|line2|xxxx|\u001b/);
    expect((error as Error).message).toContain("BETTER_AUTH_SECRET");
  });
  it("accepts a value of exactly 8 KiB, requires DATABASE_URL and ignores unselected controls", async () => {
    expect(
      Object.keys(
        (
          await loadVerificationEnv(
            await write(`DATABASE_URL=${"p".repeat(8192)}\n`),
          )
        ).values,
      ),
    ).toEqual(["DATABASE_URL"]);
    await expect(
      loadVerificationEnv(await write("CLIENT_ORIGIN=http://x\n")),
    ).rejects.toMatchObject({ code: "DATABASE_URL_REQUIRED" });
    expect(
      (
        await loadVerificationEnv(
          await write('DATABASE_URL=postgres://h/d\nUNUSED="a\nb"\n'),
        )
      ).values.DATABASE_URL,
    ).toBe("postgres://h/d");
    await chmod(await write("DATABASE_URL=x"), 0o600);
  });
});
