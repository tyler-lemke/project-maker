import { mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import {
  captureArtifact,
  publishArtifact,
  storeArtifact,
} from "../src/setup/artifacts.js";
import { textSources } from "../src/setup/compose.js";
import { applyUpgrade, planUpgrade } from "../src/setup/upgrades.js";
import { fixturePlan } from "./setup-fixture.js";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "pm-upgrade-"));
  const cache = join(root, "cache");
  const plan = await fixturePlan();
  const base = textSources({
    "unchanged.ts": "old",
    "custom.ts": "base",
    "removed.ts": "remove",
  });
  const artifact = captureArtifact(plan, base);
  await storeArtifact(artifact, base, cache);
  const project = await publishArtifact(artifact, base, { output: root });
  const next = textSources({
    "unchanged.ts": "new",
    "custom.ts": "upstream changed",
    "added.ts": "add",
  });
  const target = captureArtifact(plan, next);
  await storeArtifact(target, next, cache);
  return { root, cache, project, target };
}
it("uses three-way conflicts, preserves explicit local edits, and keeps immutable completion provenance", async () => {
  const f = await fixture();
  await writeFile(join(f.project, "custom.ts"), "my edit");
  const marker = await readFile(join(f.project, "project-maker.json"));
  const review = await planUpgrade(f.project, f.target.id, { cache: f.cache });
  expect(review.changes.find((c) => c.path === "custom.ts")?.action).toBe(
    "conflict",
  );
  expect(review.changes.find((c) => c.path === "custom.ts")?.preview).toEqual({
    base: "base",
    local: "my edit",
    target: "upstream changed",
  });
  await expect(applyUpgrade(review, f.cache)).rejects.toThrow(
    /Resolve conflicts/,
  );
  expect(await readFile(join(f.project, "unchanged.ts"), "utf8")).toBe("old");
  const accepted = await planUpgrade(f.project, f.target.id, {
    cache: f.cache,
    keepLocal: ["custom.ts"],
  });
  const result = await applyUpgrade(accepted, f.cache);
  expect(await readFile(join(f.project, "custom.ts"), "utf8")).toBe("my edit");
  expect(await readFile(join(f.project, "unchanged.ts"), "utf8")).toBe("new");
  expect(await readFile(join(f.project, "added.ts"), "utf8")).toBe("add");
  expect(await readFile(join(f.project, "project-maker.json"))).toEqual(marker);
  expect(result.changed).toContain("removed.ts");
  expect(await readFile(join(result.backup, "review.json"), "utf8")).toContain(
    accepted.id,
  );
  const repeat = await planUpgrade(f.project, f.target.id, { cache: f.cache });
  expect(repeat.changes.every((c) => c.action === "keep")).toBe(true);
});
it("rejects stale reviews and linked managed files before mutation", async () => {
  const f = await fixture();
  const review = await planUpgrade(f.project, f.target.id, { cache: f.cache });
  await writeFile(join(f.project, "unchanged.ts"), "a later edit");
  await expect(applyUpgrade(review, f.cache)).rejects.toThrow(
    /changed after review/,
  );
  expect(await readFile(join(f.project, "unchanged.ts"), "utf8")).toBe(
    "a later edit",
  );
  const foreign = join(f.root, "foreign.ts");
  await writeFile(foreign, "keep");
  await symlink(foreign, join(f.project, "added.ts"));
  await expect(
    planUpgrade(f.project, f.target.id, { cache: f.cache }),
  ).rejects.toThrow(/linked/);
  expect(await readFile(foreign, "utf8")).toBe("keep");
});
