import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  defaultInspection,
  type InspectionServices,
} from "../src/application/inspection.js";
import { editDraft, type IntentDraft } from "../src/application/intent.js";
import { planFromDraft } from "../src/application/planning.js";
import { captureArtifact, storeArtifact } from "../src/setup/artifacts.js";
import type { Sources } from "../src/setup/compose.js";
import { draftOf } from "./application-fixture.js";
import {
  closeSessions,
  fits,
  KEY,
  rightPane,
  session,
  settle,
} from "./fixtures/ink-session.js";

vi.setConfig({ testTimeout: 60000 });
const execute = promisify(execFile);
let root: string;
let cache: string;
let out: string;
let id: string;
let files: Sources;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pm-inspect-ui-"));
  cache = join(root, "cache dir");
  out = join(root, "out folder");
  await mkdir(out);
  const { plan } = await planFromDraft(
    draftOf({ profile: { app: "cli", name: "demo" } }),
    { cache },
  );
  files = new Map([
    [
      "package.json",
      {
        data: Buffer.from('{"name":"demo","version":"1.0.0"}\n'),
        executable: false,
      },
    ],
    ["package-lock.json", { data: Buffer.from("{}\n"), executable: false }],
    [
      "bin/run.sh",
      {
        data: Buffer.from("#!/bin/sh\necho \u001b[31mred\u001b[0m\n"),
        executable: true,
      },
    ],
    [
      "assets/blob.bin",
      { data: Buffer.from([0, 1, 2, 255, 0, 7]), executable: false },
    ],
  ]);
  const artifact = captureArtifact(plan, files);
  id = artifact.id;
  await storeArtifact(artifact, files, cache);
});
afterEach(closeSessions);
const draftIn = (): IntentDraft =>
  editDraft(draftOf({ profile: { app: "cli", name: "demo" } }), {
    execution: { output: out, cache },
  });
type S = ReturnType<typeof session>;
const counted = () => {
  const calls = {
    diagnose: 0,
    inventory: 0,
    artifact: 0,
    preview: 0,
    review: 0,
    run: 0,
    history: 0,
    runDetail: 0,
    upgradeReview: 0,
    upgradeApply: 0,
  };
  const services: InspectionServices = {
    diagnose: (...a) => (calls.diagnose++, defaultInspection.diagnose(...a)),
    inventory: (...a) => (calls.inventory++, defaultInspection.inventory(...a)),
    artifact: (...a) => (calls.artifact++, defaultInspection.artifact(...a)),
    preview: (...a) => (calls.preview++, defaultInspection.preview(...a)),
    review: (...a) => (calls.review++, defaultInspection.review(...a)),
    run: (...a) => (calls.run++, defaultInspection.run(...a)),
    history: (...a) => (calls.history++, defaultInspection.history(...a)),
    runDetail: (...a) => (calls.runDetail++, defaultInspection.runDetail(...a)),
    upgradeReview: (...a) => (
      calls.upgradeReview++,
      defaultInspection.upgradeReview(...a)
    ),
    upgradeApply: (...a) => (
      calls.upgradeApply++,
      defaultInspection.upgradeApply(...a)
    ),
  };
  return { calls, services };
};
const total = (c: Record<string, number>) =>
  Object.values(c).reduce((a, b) => a + b, 0);
const waitFor = async (s: S, text: string | RegExp, ms = 30000) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const pane = rightPane(s.frame());
    if (typeof text === "string" ? pane.includes(text) : text.test(pane))
      return;
    await settle();
  }
  throw new Error(`Never saw ${String(text)}:\n${s.frame()}`);
};
const focusOn = async (s: S, label: string) => {
  for (let i = 0; i < 40; i++) {
    if (s.lines().some((l) => l.includes("›") && l.includes(label))) return;
    await s.press(KEY.down);
  }
  throw new Error(`Never focused ${label}:\n${s.frame()}`);
};
const open = async (
  columns = 120,
  rows = 40,
  services?: InspectionServices,
) => {
  const s = session(columns, rows, { draft: draftIn(), inspection: services });
  await settle();
  for (let i = 0; i < 5; i++) await s.press("]");
  expect(s.frame()).toContain("DIAGNOSE & CACHE");
  return s;
};
const typePath = async (s: S, label: string, text: string) => {
  await focusOn(s, label);
  for (let i = 0; i < text.length; i += 8) await s.press(text.slice(i, i + 8));
  await s.press(KEY.enter);
};
/** Read the inventory and open the one artifact. */
const openArtifact = async (s: S) => {
  await focusOn(s, "Read cache inventory");
  await s.press(KEY.enter);
  await waitFor(s, "1 artifacts");
  await focusOn(s, id.slice(0, 12));
  await s.press(KEY.enter);
  // Wide layouts show the record; narrow ones show the longer control list.
  for (let i = 0; i < 100; i++) {
    if (
      /Package demo/.test(rightPane(s.frame())) ||
      /↓ \d+ more/.test(s.frame())
    )
      return;
    await settle();
  }
  throw new Error(`The artifact never loaded:\n${s.frame()}`);
};

describe("inspect views call a service only on Enter", () => {
  it("navigating, re-rendering, resizing and typing paths call nothing; Diagnose runs the real read-only probes once per press", async () => {
    const { calls, services } = counted();
    const s = await open(120, 40, services);
    await s.resize({ columns: 100, rows: 30 });
    await s.resize({ columns: 120, rows: 40 });
    await focusOn(s, "Read cache inventory");
    expect(total(calls)).toBe(0);
    await focusOn(s, "Diagnose tools");
    await s.press(KEY.enter);
    await waitFor(s, "Native execution: not performed");
    expect(calls.diagnose).toBe(1);
    const pane = rightPane(s.frame());
    expect(pane).toMatch(/✓ Node\.js \(required\) ready/);
    expect(pane).toMatch(/npm \(required\)/);
    expect(pane).toMatch(/Output parent \(required\)/);
    expect(pane).toMatch(/Required prerequisites ready/);
    // Pressing again is an explicit refresh: one more call, not a loop.
    await s.press(KEY.enter);
    await waitFor(s, "Native execution: not performed");
    expect(calls.diagnose).toBe(2);
    await settle();
    expect(total(calls)).toBe(2);
    fits(s, 120, 40);
  });
  it("Esc stops a hung diagnostic and releases its probes; the screen stays and nothing is shown as checked", async () => {
    let aborted = false;
    const services: InspectionServices = {
      ...defaultInspection,
      diagnose: (_plan, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("cancelled"));
          });
        }),
    };
    const s = await open(120, 40, services);
    await s.press(KEY.enter);
    await waitFor(s, "Running read-only probes");
    await s.press(KEY.esc);
    await settle();
    expect(aborted).toBe(true);
    expect(s.frame()).toContain("DIAGNOSE & CACHE");
    expect(rightPane(s.frame())).not.toMatch(/Required prerequisites ready/);
    expect(s.outcomes).toEqual([]);
  });
});

describe("cache and artifact inspection", () => {
  it("shows inventory with corrupt records, scoped evidence and sanitized bounded previews, changing nothing", async () => {
    await writeFile(join(cache, `artifact-${"c".repeat(64)}.json`), "{broken");
    const before = (await readdir(cache)).sort();
    const { calls, services } = counted();
    const s = await open(120, 40, services);
    await focusOn(s, "Read cache inventory");
    await s.press(KEY.enter);
    await waitFor(s, "1 artifacts");
    expect(rightPane(s.frame())).toMatch(/1 unreadable or unsafe records/);
    expect(rightPane(s.frame())).toMatch(
      /Dependency cache completeness: not assessed/,
    );
    await focusOn(s, id.slice(0, 12));
    await s.press(KEY.enter);
    await waitFor(s, "Package demo");
    const pane = rightPane(s.frame());
    expect(pane).toMatch(/Lock captured/);
    expect(pane).toMatch(/Evidence for this artifact:/);
    expect(pane).not.toMatch(/Verification recorded for this artifact/);
    await focusOn(s, "bin/run.sh");
    await s.press(KEY.enter);
    await waitFor(s, "Preview (not executed)");
    expect(s.frame()).not.toContain("\u001b");
    expect(rightPane(s.frame())).toContain("echo");
    await focusOn(s, "assets/blob.bin");
    await s.press(KEY.enter);
    await waitFor(s, "Binary content: not shown");
    expect(calls).toMatchObject({
      inventory: 1,
      artifact: 1,
      preview: 2,
      review: 0,
      run: 0,
    });
    expect((await readdir(cache)).sort()).toEqual(before);
  });
  it("shows an uncached artifact precisely, keeps focus and lets Esc go back", async () => {
    const s = await open();
    await focusOn(s, "Read cache inventory");
    await s.press(KEY.enter);
    await waitFor(s, "1 artifacts");
    await unlink(join(cache, `artifact-${id}.json`));
    await focusOn(s, id.slice(0, 12));
    await s.press(KEY.enter);
    await waitFor(s, "ARTIFACT_UNAVAILABLE");
    expect(rightPane(s.frame())).toMatch(
      /may have been cleared\. Nothing was recreated/,
    );
    expect(s.lines().some((l) => l.includes("›"))).toBe(true);
    await s.press(KEY.esc);
    expect(s.frame()).toContain("RECIPE");
    expect(s.outcomes).toEqual([]);
  });
});

describe("reviewed export and replay through the interface", () => {
  it("exports to a path with spaces only after review and Create, refuses collisions and leaves existing bytes alone", async () => {
    const { calls, services } = counted();
    const s = await open(120, 40, services);
    await openArtifact(s);
    const target = join(out, "export one");
    // Names with spaces are not valid folder names: the review refuses and writes nothing.
    await typePath(s, "Export to", target);
    await focusOn(s, "Review export");
    await s.press(KEY.enter);
    await waitFor(s, "INVALID_NAME");
    expect(await readdir(out)).toEqual([]);
    await s.press(KEY.enter); // Back
    const good = join(out, "export-one");
    await focusOn(s, "Export to");
    await s.press(KEY.ctrlU);
    await typePath(s, "Export to", good);
    await focusOn(s, "Review export");
    await s.press(KEY.enter);
    await waitFor(s, "Destination (new, never overwritten)");
    expect(calls).toMatchObject({ review: 2, run: 0 });
    expect(await readdir(out)).toEqual([]);
    expect(s.lines().some((l) => l.includes("› Back"))).toBe(true);
    await s.press(KEY.enter); // Back
    expect(await readdir(out)).toEqual([]);
    await focusOn(s, "Review export");
    await s.press(KEY.enter);
    await waitFor(s, "Destination (new");
    await focusOn(s, "Create new export");
    await s.press(KEY.enter);
    await waitFor(s, "Source only: nothing was installed or verified");
    expect(calls.run).toBe(1);
    const sha = (await import("node:crypto"))
      .createHash("sha256")
      .update(files.get("package.json")!.data)
      .digest("hex");
    expect(await readFile(join(good, "blobs", sha))).toEqual(
      files.get("package.json")!.data,
    );
    await s.press(KEY.enter); // Done
    // The same path now collides: Create is not offered and the bytes stay.
    const manifest = await readFile(join(good, "artifact.json"), "utf8");
    await focusOn(s, "Review export");
    await s.press(KEY.enter);
    await waitFor(s, "DESTINATION_EXISTS");
    expect(s.lines().some((l) => l.includes("Create new export"))).toBe(true);
    await s.press(KEY.enter); // Back (focus starts there)
    expect(calls.run).toBe(1);
    expect(await readFile(join(good, "artifact.json"), "utf8")).toBe(manifest);
  });
  it("replays under a different folder name with identical bytes and executable modes, keeping the captured package name", async () => {
    const { calls, services } = counted();
    const s = await open(120, 40, services);
    await openArtifact(s);
    await typePath(s, "Replay into folder", out);
    await typePath(s, "Replay folder name", "renamed-copy");
    await focusOn(s, "Review replay");
    await s.press(KEY.enter);
    await waitFor(s, "Captured package name stays");
    expect(rightPane(s.frame())).toContain('"demo"');
    expect(await readdir(out)).toEqual([]);
    await focusOn(s, "Create new replay");
    await s.press(KEY.enter);
    await waitFor(s, /Replayed:/);
    expect(calls.run).toBe(1);
    const created = join(out, "renamed-copy");
    for (const [path, file] of files) {
      expect(await readFile(join(created, path))).toEqual(file.data);
      expect(((await stat(join(created, path))).mode & 0o111) !== 0).toBe(
        file.executable,
      );
    }
    expect(
      JSON.parse(await readFile(join(created, "package.json"), "utf8")).name,
    ).toBe("demo");
    // Both operations are recorded in the cache's journal.
    expect((await readdir(join(cache, "runs"))).length).toBe(1);
  });
});

describe("inspect at the documented sizes", () => {
  it.each([
    [120, 40],
    [80, 24],
    [60, 24],
    [60, 18],
  ])("fits %ix%i with an artifact open", async (columns, rows) => {
    const s = await open(columns, rows);
    await openArtifact(s);
    fits(s, columns, rows);
    await focusOn(s, "Review replay");
    await s.press(KEY.enter);
    await waitFor(s, /Destination/);
    fits(s, columns, rows);
  });
});

describe("headless commands are unchanged", () => {
  const cli = resolve("src/cli/main.ts");
  const run = (args: string[]) =>
    execute(process.execPath, ["--import", "tsx", cli, ...args], {
      env: { ...process.env, NO_COLOR: "1" },
    });
  it("cache list and doctor print one JSON document with no interface text", async () => {
    const inventory = await run(["cache", "list", "--cache", cache, "--json"]);
    expect(inventory.stderr).toBe("");
    expect(JSON.parse(inventory.stdout)).toMatchObject({
      artifacts: [{ id }],
      dependencies: "not assessed",
    });
    expect(inventory.stdout).not.toContain("\u001b");
    const doctor = await run(["doctor", "--output", out, "--json"]);
    expect(JSON.parse(doctor.stdout)).toMatchObject({
      nativeExecution: "not performed",
      ready: true,
    });
    expect(doctor.stdout).not.toContain("\u001b");
  });
});

describe("operation history (read-only)", () => {
  let project: string;
  let runId: string;
  beforeEach(async () => {
    const { executeGenerate } = await import("../src/application/execute.js");
    const { plan } = await planFromDraft(
      draftOf({ profile: { app: "cli", name: "hist" } }),
      { cache },
    );
    const result = await executeGenerate(plan, { cache, output: out });
    project = result.created;
    runId = result.runId;
  });
  const openHistory = async (
    columns = 120,
    rows = 40,
    services?: InspectionServices,
  ) => {
    const s = await open(columns, rows, services);
    await focusOn(s, "Read operation history");
    await s.press(KEY.enter);
    await waitFor(s, /1 operations/);
    await focusOn(s, runId.slice(0, 8));
    return s;
  };
  it("lists runs only on Enter, compares one with the project, and executes nothing", async () => {
    const { calls, services } = counted();
    const s = await open(120, 40, services);
    await focusOn(s, "Read operation history");
    expect(calls.history + calls.runDetail).toBe(0);
    await s.press(KEY.enter);
    await waitFor(s, /1 operations/);
    await focusOn(s, runId.slice(0, 8));
    expect(rightPane(s.frame())).toMatch(/generate complete/);
    expect(calls.runDetail).toBe(0);
    const before = await readdir(project);
    await s.press(KEY.enter);
    await waitFor(s, "Retry is allowed");
    expect(calls).toMatchObject({ history: 1, runDetail: 1 });
    expect(rightPane(s.frame())).toMatch(
      /On disk now: source verified, install not-captured/,
    );
    expect(rightPane(s.frame())).toMatch(/project-maker runs retry/);
    expect(await readdir(project)).toEqual(before);
    fits(s, 120, 40);
  });
  it("shows why a retry is blocked, including a held lock, and never offers to run it", async () => {
    const { acquireProjectLock } = await import("../src/operations/lock.js");
    const held = await acquireProjectLock(
      project,
      "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    );
    const bytes = await readFile(held.path);
    const s = await openHistory();
    await s.press(KEY.enter);
    await waitFor(s, "Not retryable: OPERATION_LOCKED");
    expect(rightPane(s.frame())).toMatch(/Lock: present/);
    expect(s.frame()).not.toMatch(/Create new|Review retry/);
    expect(await readFile(held.path)).toEqual(bytes);
    await held.release();
  });
  it.each([
    [120, 40],
    [80, 24],
    [60, 24],
    [60, 18],
  ])("fits %ix%i with a run open", async (columns, rows) => {
    const s = await openHistory(columns, rows);
    await s.press(KEY.enter);
    for (
      let i = 0;
      i < 100 && !/Retry|Recorded|On disk/.test(rightPane(s.frame()));
      i++
    )
      await settle();
    fits(s, columns, rows);
  });
});
