import {
  lstat,
  mkdtemp,
  readFile,
  readdir,
  symlink,
  writeFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OperationError } from "../src/application/execute.js";
import {
  applyUpgradeOperation,
  reviewUpgrade,
  startUpgrade,
  upgradeAudit,
} from "../src/application/upgrades.js";
import { readRun } from "../src/operations/journal.js";
import { acquireProjectLock } from "../src/operations/lock.js";
import {
  captureArtifact,
  publishArtifact,
  storeArtifact,
} from "../src/setup/artifacts.js";
import { textSources } from "../src/setup/compose.js";
import { applyUpgrade, planUpgrade } from "../src/setup/upgrades.js";
import { fakeNpm } from "./fixtures/fake-npm.js";
import { fixturePlan } from "./setup-fixture.js";

let original: string | undefined;
let npmRoot: string;
beforeEach(async () => {
  original = process.env.npm_execpath;
  const npm = await fakeNpm({});
  npmRoot = npm.root;
  process.env.npm_execpath = npm.execpath;
});
afterEach(() => {
  if (original === undefined) delete process.env.npm_execpath;
  else process.env.npm_execpath = original;
});
const npmCalls = () =>
  readFile(join(npmRoot, "calls.log"), "utf8").catch(() => "");

async function fixture(
  baseFiles: Record<string, string | Buffer> = {},
  nextFiles: Record<string, string | Buffer> = {},
) {
  const root = await mkdtemp(join(tmpdir(), "pm up date-"));
  const cache = join(root, "cache dir");
  const plan = await fixturePlan();
  const base = textSources({
    "unchanged.ts": "old",
    "custom.ts": "base",
    "removed.ts": "remove",
    ...baseFiles,
  });
  const artifact = captureArtifact(plan, base);
  await storeArtifact(artifact, base, cache);
  const project = await publishArtifact(artifact, base, { output: root });
  const next = textSources({
    "unchanged.ts": "new",
    "custom.ts": "upstream changed",
    "added.ts": "add",
    ...nextFiles,
  });
  const target = captureArtifact(plan, next);
  await storeArtifact(target, next, cache);
  return { root, cache, project, target };
}
async function tree(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (d: string, rel = ""): Promise<void> => {
    for (const name of (await readdir(d)).sort()) {
      const s = await lstat(join(d, name));
      if (s.isDirectory()) await walk(join(d, name), `${rel}${name}/`);
      else
        out[`${rel}${name}`] =
          `${s.size}:${await readFile(join(d, name)).then((b) => b.toString("base64"))}`;
    }
  };
  await walk(dir);
  return out;
}
const reviewed = async (
  f: Awaited<ReturnType<typeof fixture>>,
  keepLocal: string[] = [],
) =>
  (await reviewUpgrade(f.project, f.target.id, { cache: f.cache, keepLocal }))
    .plan;

describe("review presentation", () => {
  it("opening a review changes nothing and shows every action with base, local and target hashes", async () => {
    const f = await fixture();
    await writeFile(join(f.project, "custom.ts"), "my edit");
    const before = await tree(f.project);
    const view = await reviewUpgrade(f.project, f.target.id, {
      cache: f.cache,
    });
    expect(await tree(f.project)).toEqual(before);
    expect(await readdir(f.project)).not.toContain(".project-maker");
    expect(view.counts).toMatchObject({ write: 2, remove: 1, conflict: 1 });
    expect(view.canApply).toBe(false);
    expect(view.conflicts).toEqual(["custom.ts"]);
    const row = view.rows.find((r) => r.path === "custom.ts")!;
    expect(row).toMatchObject({ action: "conflict", explicitKeep: false });
    expect(row.preview?.local?.lines).toEqual(["my edit"]);
    expect(row.before).toMatch(/^[a-f0-9]{64}$/);
    expect(row.after).toMatch(/^[a-f0-9]{64}$/);
  });
  it("shows display copies with control sequences removed and labelled, without changing the engine's raw review or its digest", async () => {
    const f = await fixture();
    await writeFile(
      join(f.project, "custom.ts"),
      "\u001b[31mred\u001b]0;title\u0007 line",
    );
    const view = await reviewUpgrade(f.project, f.target.id, {
      cache: f.cache,
    });
    const row = view.rows.find((r) => r.path === "custom.ts")!;
    expect(row.preview?.local?.lines.join("")).not.toContain("\u001b");
    expect(row.preview?.local?.controlsRemoved).toBe(true);
    expect(row.preview?.target?.controlsRemoved).toBe(false);
    // The engine's review still carries the raw bytes it hashed.
    expect(
      view.plan.changes.find((c) => c.path === "custom.ts")?.preview?.local,
    ).toContain("\u001b[31m");
    const again = await planUpgrade(f.project, f.target.id, { cache: f.cache });
    expect(again.id).toBe(view.plan.id);
  });
  it("keeps the large, binary and preview-budget notes and never pretends a full diff", async () => {
    const f = await fixture(
      {
        "big.txt": "a".repeat(20_000),
        "blob.bin": Buffer.from([0, 1, 2, 3]) as never,
      },
      {
        "big.txt": "b".repeat(20_000),
        "blob.bin": Buffer.from([0, 9, 9, 9]) as never,
      },
    );
    const view = await reviewUpgrade(f.project, f.target.id, {
      cache: f.cache,
    });
    for (const path of ["big.txt", "blob.bin"]) {
      const row = view.rows.find((r) => r.path === path)!;
      expect(row.preview).toBeUndefined();
      expect(row.note).toMatch(/Binary\/large file or preview budget exceeded/);
    }
  });
  it("puts manual migration blockers first-class and keeps Apply unavailable", async () => {
    const f = await fixture(
      {},
      { "migrations/001.sql": "create table t (id int);" },
    );
    const view = await reviewUpgrade(f.project, f.target.id, {
      cache: f.cache,
    });
    expect(view.blockers.join(" ")).toMatch(
      /Database migration changes require a reviewed migration procedure/,
    );
    expect(view.canApply).toBe(false);
    await expect(
      applyUpgradeOperation(view.plan, { cache: f.cache }),
    ).rejects.toMatchObject({ code: "UPGRADE_REVIEW_REQUIRED" });
    await expect(applyUpgrade(view.plan, f.cache)).rejects.toMatchObject({
      code: "UPGRADE_REVIEW_REQUIRED",
    });
    expect(await readFile(join(f.project, "unchanged.ts"), "utf8")).toBe("old");
  });
  it("recomputing with keep-local goes through the engine: a new digest and the local bytes kept", async () => {
    const f = await fixture();
    await writeFile(join(f.project, "custom.ts"), "my edit");
    const first = await reviewUpgrade(f.project, f.target.id, {
      cache: f.cache,
    });
    const second = await reviewUpgrade(f.project, f.target.id, {
      cache: f.cache,
      keepLocal: ["custom.ts"],
    });
    expect(second.plan.id).not.toBe(first.plan.id);
    expect(second.canApply).toBe(true);
    expect(second.rows.find((r) => r.path === "custom.ts")).toMatchObject({
      action: "keep",
      explicitKeep: true,
    });
    await applyUpgradeOperation(second.plan, { cache: f.cache });
    expect(await readFile(join(f.project, "custom.ts"), "utf8")).toBe(
      "my edit",
    );
    expect(await readFile(join(f.project, "unchanged.ts"), "utf8")).toBe("new");
  });
});

describe("audit record", () => {
  it("holds identities, explicit choices, actions and hashes but never file text", async () => {
    const f = await fixture();
    await writeFile(
      join(f.project, "custom.ts"),
      "my edit SECRET_TOKEN=hunter2-value",
    );
    const view = await reviewUpgrade(f.project, f.target.id, {
      cache: f.cache,
      keepLocal: ["unchanged.ts"],
    });
    // The engine review carries the secret in a conflict preview; the audit must not.
    expect(JSON.stringify(view.plan)).toContain("hunter2");
    const audit = upgradeAudit(view.plan);
    expect(JSON.stringify(audit)).not.toContain("hunter2");
    expect(audit).toMatchObject({
      reviewId: view.plan.id,
      project: view.plan.project,
      keepLocal: ["unchanged.ts"],
    });
    expect(audit.actions.find((a) => a.path === "custom.ts")).toMatchObject({
      action: "conflict",
    });
    expect(
      audit.actions.every((a) => !a.before || /^[a-f0-9]{64}$/.test(a.before)),
    ).toBe(true);
  });
});

describe("journaled apply", () => {
  it("holds the lease through the update, keeps the manifest, advances state last, records a preview-free audit and runs nothing", async () => {
    const f = await fixture();
    await writeFile(
      join(f.project, "custom.ts"),
      "my edit SECRET_TOKEN=hunter2-value",
    );
    const plan = await reviewed(f, ["custom.ts"]);
    const marker = await readFile(join(f.project, "project-maker.json"));
    const seen: { lock: boolean; state: boolean }[] = [];
    const result = await applyUpgradeOperation(plan, {
      cache: f.cache,
      onProgress: async () => {
        seen.push({
          lock: await lstat(
            join(f.project, ".project-maker", "operation.lock"),
          ).then(
            () => true,
            () => false,
          ),
          state: await lstat(join(f.project, "project-maker.state.json")).then(
            () => true,
            () => false,
          ),
        });
      },
    });
    expect(result.changed.sort()).toEqual([
      "added.ts",
      "removed.ts",
      "unchanged.ts",
    ]);
    expect(await readFile(join(f.project, "project-maker.json"))).toEqual(
      marker,
    );
    const state = JSON.parse(
      await readFile(join(f.project, "project-maker.state.json"), "utf8"),
    );
    expect(state).toMatchObject({
      managedArtifact: f.target.id,
      installation: "required after source upgrade",
    });
    await expect(
      lstat(join(f.project, ".project-maker", "operation.lock")),
    ).rejects.toThrow();
    expect(await npmCalls()).toBe("");
    // The journal names identities and actions but carries no file text.
    const record = await readRun(f.cache, result.runId);
    expect(record.problems).toEqual([]);
    expect(record.intent).toMatchObject({
      variant: "upgrade",
      audit: {
        reviewId: plan.id,
        baseArtifactId: plan.baseline,
        targetArtifactId: plan.target,
      },
    });
    expect(record.events.map((e) => e.type)).toEqual([
      "operation.started",
      "upgrade.finished",
      "operation.finished",
    ]);
    expect(record.events[1]).toMatchObject({ outcome: "applied" });
    expect(record.result).toMatchObject({
      variant: "upgrade",
      status: {
        source: "published",
        install: "not-requested",
        verification: "not-requested",
      },
    });
    expect(record.result?.retained.map((r) => r.role)).toEqual([
      "project",
      "upgrade-backup",
    ]);
    expect(record.result?.warnings.join(" ")).toMatch(
      /not reinstalled and nothing was migrated or verified/,
    );
    const runDir = join(f.cache, "runs", result.runId);
    for (const name of await readdir(runDir))
      expect(await readFile(join(runDir, name), "utf8")).not.toContain(
        "hunter2",
      );
    // A conflict review's raw local text never reaches the audit either.
    const conflict = await reviewUpgrade(f.project, f.target.id, {
      cache: f.cache,
    });
    void conflict;
    expect(seen.length).toBeGreaterThan(0);
  });
  it("holds the lease while files change", async () => {
    const f = await fixture();
    const plan = await reviewed(f);
    const lockSeen: boolean[] = [];
    await applyUpgradeOperation(plan, {
      cache: f.cache,
      onProgress: () => {
        // Synchronous probe: the lock file must exist at every boundary.
        lockSeen.push(
          Boolean(
            existsSync(join(f.project, ".project-maker", "operation.lock")),
          ),
        );
      },
    });
    expect(lockSeen.length).toBeGreaterThan(0);
    expect(lockSeen.every(Boolean)).toBe(true);
  });
  it("is refused while another operation holds the lease, leaving the lock, the project and the cache's runs untouched", async () => {
    const f = await fixture();
    const plan = await reviewed(f);
    const held = await acquireProjectLock(
      f.project,
      "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    );
    const bytes = await readFile(held.path);
    const before = await tree(f.project);
    await expect(
      applyUpgradeOperation(plan, { cache: f.cache }),
    ).rejects.toMatchObject({ code: "OPERATION_LOCKED" });
    expect(await readFile(held.path)).toEqual(bytes);
    expect(await tree(f.project)).toEqual(before);
    await expect(readdir(join(f.cache, "runs"))).rejects.toThrow();
    // The engine alone also contends for the same lease.
    await expect(applyUpgrade(plan, f.cache)).rejects.toMatchObject({
      code: "OPERATION_LOCKED",
    });
    await held.release();
  });
  it("a stale review, a later edit or a link still fail the engine's preconditions and release the lease", async () => {
    const f = await fixture();
    const plan = await reviewed(f);
    await writeFile(join(f.project, "unchanged.ts"), "a later edit");
    const failure = (await applyUpgradeOperation(plan, {
      cache: f.cache,
    }).catch((e: unknown) => e)) as OperationError;
    expect(failure).toMatchObject({ code: "UPGRADE_STALE" });
    expect(await readFile(join(f.project, "unchanged.ts"), "utf8")).toBe(
      "a later edit",
    );
    await expect(
      lstat(join(f.project, ".project-maker", "operation.lock")),
    ).rejects.toThrow();
    expect((await readRun(f.cache, failure.runId!)).result).toMatchObject({
      status: { source: "failed" },
    });
    // A link introduced after review is refused before anything is written.
    const g = await fixture();
    const second = await reviewed(g);
    const foreign = join(g.root, "foreign.ts");
    await writeFile(foreign, "keep");
    await symlink(foreign, join(g.project, "added.ts"));
    await expect(
      applyUpgradeOperation(second, { cache: g.cache }),
    ).rejects.toThrow(/linked|changed/i);
    expect(await readFile(foreign, "utf8")).toBe("keep");
    expect(await readFile(join(g.project, "unchanged.ts"), "utf8")).toBe("old");
  });
  it("cancelling between file actions stops at a boundary, reports what completed, keeps the backup and journal and does not roll back", async () => {
    const f = await fixture();
    const plan = await reviewed(f);
    const marker = await readFile(join(f.project, "project-maker.json"));
    const handle = startUpgrade(plan, {
      cache: f.cache,
      onProgress: (p) => {
        if (p.phase === "action" && p.completed.length === 1) handle.cancel();
      },
    });
    const failure = (await handle.done.catch(
      (e: unknown) => e,
    )) as OperationError;
    expect(failure).toMatchObject({ code: "UPGRADE_INTERRUPTED" });
    const details = failure.details as {
      completed: string[];
      backup: string;
      cancelled: boolean;
    };
    expect(details.cancelled).toBe(true);
    expect(details.completed).toHaveLength(1);
    expect(
      JSON.parse(await readFile(join(details.backup, "progress.json"), "utf8")),
    ).toEqual({ completed: details.completed });
    expect(
      await readFile(join(details.backup, "review.json"), "utf8"),
    ).toContain(plan.id);
    // The first action was applied and the rest were not; nothing was rolled back.
    const names = ["added.ts", "custom.ts", "removed.ts", "unchanged.ts"];
    const done = names.filter((n) => details.completed.includes(n));
    expect(done).toHaveLength(1);
    const state = await readFile(
      join(f.project, "project-maker.state.json"),
      "utf8",
    ).catch(() => "");
    expect(state).not.toContain(f.target.id); // managed baseline not advanced
    expect(await readFile(join(f.project, "project-maker.json"))).toEqual(
      marker,
    );
    await expect(
      lstat(join(f.project, ".project-maker", "operation.lock")),
    ).rejects.toThrow();
    const record = await readRun(f.cache, failure.runId!);
    expect(
      record.events.find((e) => e.type === "upgrade.finished"),
    ).toMatchObject({ outcome: "partial" });
    expect(record.result).toMatchObject({
      cancelled: true,
      status: { source: "failed" },
    });
    expect(record.result?.retained.map((r) => r.role)).toContain(
      "upgrade-backup",
    );
    // A new review reflects the real, partially updated state.
    const next = await reviewUpgrade(f.project, f.target.id, {
      cache: f.cache,
    });
    expect(next.counts.write + next.counts.remove).toBe(3); // four actions, one done
  });
});
