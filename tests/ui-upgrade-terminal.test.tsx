import { lstat, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  defaultInspection,
  type InspectionServices,
} from "../src/application/inspection.js";
import { editDraft } from "../src/application/intent.js";
import {
  captureArtifact,
  publishArtifact,
  storeArtifact,
} from "../src/setup/artifacts.js";
import { textSources } from "../src/setup/compose.js";
import { draftOf } from "./application-fixture.js";
import { fakeNpm } from "./fixtures/fake-npm.js";
import {
  closeSessions,
  fits,
  KEY,
  rightPane,
  session,
  settle,
} from "./fixtures/ink-session.js";
import { fixturePlan } from "./setup-fixture.js";

vi.setConfig({ testTimeout: 90000 });
let original: string | undefined;
let npmRoot: string;
let root: string;
let cache: string;
let project: string;
let targetId: string;
beforeEach(async () => {
  original = process.env.npm_execpath;
  const npm = await fakeNpm({});
  npmRoot = npm.root;
  process.env.npm_execpath = npm.execpath;
  root = await mkdtemp(join(tmpdir(), "pm up ink-"));
  cache = join(root, "cache dir");
  const plan = await fixturePlan();
  const base = textSources({
    "unchanged.ts": "old",
    "custom.ts": "base",
    "removed.ts": "remove",
  });
  const artifact = captureArtifact(plan, base);
  await storeArtifact(artifact, base, cache);
  project = await publishArtifact(artifact, base, { output: root });
  const next = textSources({
    "unchanged.ts": "new",
    "custom.ts": "upstream changed",
    "added.ts": "add",
  });
  const target = captureArtifact(plan, next);
  await storeArtifact(target, next, cache);
  targetId = target.id;
});
afterEach(() => {
  closeSessions();
  if (original === undefined) delete process.env.npm_execpath;
  else process.env.npm_execpath = original;
});
type S = ReturnType<typeof session>;
const npmCalls = () =>
  readFile(join(npmRoot, "calls.log"), "utf8").catch(() => "");
const waitFor = async (s: S, text: string | RegExp, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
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
const counted = () => {
  const calls = { upgradeReview: 0, upgradeApply: 0 };
  const services: InspectionServices = {
    ...defaultInspection,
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
async function tree(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (d: string, rel = ""): Promise<void> => {
    for (const name of (await readdir(d)).sort()) {
      const s = await lstat(join(d, name));
      if (s.isDirectory()) await walk(join(d, name), `${rel}${name}/`);
      else
        out[`${rel}${name}`] = (await readFile(join(d, name))).toString(
          "base64",
        );
    }
  };
  await walk(dir);
  return out;
}
/** Open Inspect, read the inventory and the target artifact, type the project and review the upgrade. */
async function reviewUpgrade(
  columns = 120,
  rows = 40,
  services?: InspectionServices,
) {
  const s = session(columns, rows, {
    draft: editDraft(draftOf(), { execution: { cache } }),
    inspection: services,
  });
  await settle();
  for (let i = 0; i < 5; i++) await s.press("]");
  await focusOn(s, "Read cache inventory");
  await s.press(KEY.enter);
  await waitFor(s, /2 artifacts/);
  await focusOn(s, targetId.slice(0, 12));
  await s.press(KEY.enter);
  for (let i = 0; i < 100; i++) {
    if (/Package|↓ \d+ more/.test(rightPane(s.frame()) + s.frame())) break;
    await settle();
  }
  await focusOn(s, "Upgrade project at");
  for (let i = 0; i < project.length; i += 8)
    await s.press(project.slice(i, i + 8));
  await s.press(KEY.enter);
  await focusOn(s, "Review upgrade to this artifact");
  await s.press(KEY.enter);
  await waitFor(s, /Review [a-f0-9]{12}:/);
  return s;
}

describe("managed upgrade in the interface", () => {
  it("opening and navigating the review changes nothing and shows hashes, previews and the unavailable Apply", async () => {
    await writeFile(join(project, "custom.ts"), "my edit");
    const before = await tree(project);
    const { calls, services } = counted();
    const s = await reviewUpgrade(120, 40, services);
    expect(calls).toEqual({ upgradeReview: 1, upgradeApply: 0 });
    expect(rightPane(s.frame())).toMatch(/1 conflict/);
    expect(rightPane(s.frame())).toMatch(/Apply is unavailable/);
    expect(s.lines().some((l) => l.includes("› Back"))).toBe(true);
    await focusOn(s, "conflict custom.ts");
    const pane = rightPane(s.frame());
    expect(pane).toMatch(
      /base [a-f0-9]{12} · local [a-f0-9]{12} · target [a-f0-9]{12}/,
    );
    expect(pane).toMatch(/│ my edit/);
    expect(await tree(project)).toEqual(before);
    await expect(lstat(join(project, ".project-maker"))).rejects.toThrow();
    expect(await npmCalls()).toBe("");
    fits(s, 120, 40);
  });
  it("keep-local rebuilds the review with a new digest and enables Apply, which updates exactly the displayed files", async () => {
    await writeFile(join(project, "custom.ts"), "my edit");
    const marker = await readFile(join(project, "project-maker.json"));
    const { calls, services } = counted();
    const s = await reviewUpgrade(120, 40, services);
    const first = /Review ([a-f0-9]{12}):/.exec(rightPane(s.frame()))![1];
    await focusOn(s, "conflict custom.ts");
    await s.press(KEY.enter);
    await waitFor(s, /1 kept by you/);
    expect(calls.upgradeReview).toBe(2);
    expect(/Review ([a-f0-9]{12}):/.exec(rightPane(s.frame()))![1]).not.toBe(
      first,
    );
    expect(rightPane(s.frame())).toMatch(/Apply writes exactly this review/);
    expect(await readFile(join(project, "unchanged.ts"), "utf8")).toBe("old");
    await focusOn(s, "Apply this review");
    await s.press(KEY.enter);
    await waitFor(s, "Source updated");
    expect(calls.upgradeApply).toBe(1);
    expect(await readFile(join(project, "custom.ts"), "utf8")).toBe("my edit");
    expect(await readFile(join(project, "unchanged.ts"), "utf8")).toBe("new");
    expect(await readFile(join(project, "added.ts"), "utf8")).toBe("add");
    await expect(lstat(join(project, "removed.ts"))).rejects.toThrow();
    expect(await readFile(join(project, "project-maker.json"))).toEqual(marker);
    expect(
      JSON.parse(
        await readFile(join(project, "project-maker.state.json"), "utf8"),
      ),
    ).toMatchObject({
      managedArtifact: targetId,
      installation: "required after source upgrade",
    });
    expect(rightPane(s.frame())).toMatch(
      /not reinstalled and nothing was migrated or verified/,
    );
    expect(await npmCalls()).toBe("");
    await expect(
      lstat(join(project, ".project-maker", "operation.lock")),
    ).rejects.toThrow();
    // Done returns to inspection; nothing else is written.
    await s.press(KEY.enter);
    expect(s.frame()).toContain("DIAGNOSE & CACHE");
  });
  it("a file changed after the review makes Apply fail on the engine's preconditions and writes nothing", async () => {
    const s = await reviewUpgrade();
    await writeFile(join(project, "unchanged.ts"), "a later edit");
    await focusOn(s, "Apply this review");
    await s.press(KEY.enter);
    await waitFor(s, "UPGRADE_STALE");
    expect(await readFile(join(project, "unchanged.ts"), "utf8")).toBe(
      "a later edit",
    );
    expect(
      await readFile(join(project, "added.ts"), "utf8").catch(() => "none"),
    ).toBe("none");
    expect(rightPane(s.frame())).toMatch(/Nothing was rolled back/);
  });
  it("Esc during an apply asks the engine to stop at a safe boundary and reports what completed", async () => {
    let started!: () => void;
    const running = new Promise<void>((r) => (started = r));
    const services: InspectionServices = {
      ...defaultInspection,
      // Waits until the interface asks to stop, then lets the real engine see that request.
      upgradeApply: (plan, options) =>
        new Promise((resolve, reject) => {
          started();
          options.signal.addEventListener("abort", () => {
            defaultInspection.upgradeApply(plan, options).then(resolve, reject);
          });
        }),
    };
    const s = await reviewUpgrade(120, 40, services);
    await focusOn(s, "Apply this review");
    const before = await tree(project);
    await s.press(KEY.enter);
    await running;
    await waitFor(s, /Esc or Ctrl\+C stops at the next safe boundary/);
    await s.press(KEY.esc);
    await waitFor(s, "UPGRADE_INTERRUPTED");
    expect(rightPane(s.frame())).toMatch(
      /Stopped at a safe boundary at your request/,
    );
    expect(rightPane(s.frame())).toMatch(/0 file action\(s\) completed/);
    expect(rightPane(s.frame())).toMatch(/Backup and progress record/);
    expect(s.outcomes).toEqual([]);
    const after = await tree(project);
    // Only the recovery folder was added; no managed file changed and nothing rolled back.
    for (const [path, bytes] of Object.entries(before))
      expect(after[path]).toBe(bytes);
    expect(
      Object.keys(after)
        .filter((p) => !(p in before))
        .every((p) => p.startsWith(".project-maker/upgrade-")),
    ).toBe(true);
    expect(
      await readFile(join(project, "project-maker.state.json"), "utf8").catch(
        () => "",
      ),
    ).not.toContain(targetId);
  });
  it.each([
    [120, 40],
    [80, 24],
    [60, 24],
    [60, 18],
  ])("fits %ix%i for the review and the result", async (columns, rows) => {
    await writeFile(join(project, "custom.ts"), "my edit\n".repeat(30));
    const s = await reviewUpgrade(columns, rows);
    fits(s, columns, rows);
    await focusOn(s, "conflict custom.ts");
    fits(s, columns, rows);
    await s.press(KEY.enter);
    await settle();
    await focusOn(s, "Apply this review");
    await s.press(KEY.enter);
    for (
      let i = 0;
      i < 100 && !/UPGRADE|Source updated/.test(rightPane(s.frame()));
      i++
    )
      await settle();
    fits(s, columns, rows);
  });
});
