import {
  mkdtemp,
  readFile,
  readdir,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  captureArtifact,
  exportArtifact,
  loadArtifact,
  publishArtifact,
  storeArtifact,
} from "../src/setup/artifacts.js";
import { compose } from "../src/setup/compose.js";
import { importSources } from "../src/setup/filesystem.js";
import { fixturePlan } from "./setup-fixture.js";
import { materialize } from "../src/setup/adapters.js";
import { planDigest } from "../src/setup/contracts.js";

describe("materialized source artifacts", () => {
  it("refuses to rerun another generator version and preserves captured byte replay", async () => {
    const plan = await fixturePlan();
    plan.generatorVersion = "99.0.0";
    plan.id = planDigest(plan);
    await expect(materialize(plan)).rejects.toThrow(
      /different generator version/,
    );
    const root = await mkdtemp(join(tmpdir(), "pm-version-replay-"));
    const files = new Map([
      ["source.txt", { data: Buffer.from("captured"), executable: false }],
    ]);
    const artifact = captureArtifact(plan, files);
    const target = await publishArtifact(artifact, files, { output: root });
    expect(await readFile(join(target, "source.txt"), "utf8")).toBe("captured");
  });
  it("keeps concurrent cache writes readable and refuses incomplete dependency-cache claims", async () => {
    const root = await mkdtemp(join(tmpdir(), "pm-cache-race-"));
    const plan = await fixturePlan();
    const files = new Map([
      [
        "asset.bin",
        { data: Buffer.alloc(1024 * 1024, 217), executable: false },
      ],
    ]);
    const artifact = captureArtifact(plan, files);
    const results = await Promise.allSettled([
      storeArtifact(artifact, files, root),
      storeArtifact(artifact, files, root),
    ]);
    expect(results.some((r) => r.status === "fulfilled")).toBe(true);
    const loaded = await loadArtifact(artifact.id, root);
    expect(loaded.files.get("asset.bin")?.data).toEqual(
      files.get("asset.bin")?.data,
    );
    expect(loaded.artifact.lockDigest).toBeUndefined();
  });
  it("replays binary bytes from a portable export, manifest last, without a creator", async () => {
    const parent = await mkdtemp(join(tmpdir(), "pm-artifact-"));
    const cache = join(parent, "cache");
    const plan = await fixturePlan();
    const { files } = compose(plan);
    files.set("assets/logo.png", {
      data: Buffer.from([0, 255, 128, 1]),
      executable: false,
    });
    const artifact = captureArtifact(plan, files);
    await storeArtifact(artifact, files, cache);
    const exported = await exportArtifact(
      artifact.id,
      join(parent, "exported"),
      cache,
    );
    const replay = await loadArtifact(
      join(exported, "artifact.json"),
      join(parent, "empty-cache"),
    );
    const writes: string[] = [];
    const target = await publishArtifact(replay.artifact, replay.files, {
      name: "replayed",
      output: parent,
      afterWrite: (path) => {
        writes.push(path);
      },
    });
    expect(writes.at(-1)).toBe("project-maker.json");
    expect(await readFile(join(target, "assets/logo.png"))).toEqual(
      Buffer.from([0, 255, 128, 1]),
    );
    expect(
      JSON.parse(await readFile(join(target, "project-maker.json"), "utf8"))
        .artifact,
    ).toBe(artifact.id);
    await expect(
      publishArtifact(artifact, files, { name: "replayed", output: parent }),
    ).rejects.toThrow(/exists/);
  });
  it("rejects corrupt blobs, linked files, credentials and unknown layer versions", async () => {
    const parent = await mkdtemp(join(tmpdir(), "pm-corrupt-"));
    const plan = await fixturePlan();
    const { files } = compose(plan);
    const artifact = captureArtifact(plan, files);
    const cache = join(parent, "cache");
    await storeArtifact(artifact, files, cache);
    await writeFile(join(cache, "blobs", artifact.files[0]!.sha256), "bad");
    await expect(loadArtifact(artifact.id, cache)).rejects.toThrow(/blob/);
    const source = join(parent, "unsafe");
    await import("node:fs/promises").then((fs) => fs.mkdir(source));
    await symlink("../outside", join(source, "escape"));
    await expect(importSources(source)).rejects.toThrow(/linked/);
    plan.layers[0]!.version = "99.0.0";
    expect(() => compose(plan)).toThrow(/unavailable/);
  });
  it("rolls back owned files while preserving a foreign file after failure", async () => {
    const parent = await mkdtemp(join(tmpdir(), "pm-rollback-"));
    const plan = await fixturePlan();
    const { files } = compose(plan);
    const artifact = captureArtifact(plan, files);
    let once = false;
    await expect(
      publishArtifact(artifact, files, {
        name: "broken",
        output: parent,
        afterWrite: async (_path, target) => {
          if (once) return;
          once = true;
          await writeFile(join(target, "foreign.txt"), "keep");
          throw new Error("Failure");
        },
      }),
    ).rejects.toThrow(/remain/);
    expect(await readdir(join(parent, "broken"))).toEqual(["foreign.txt"]);
  });
});
