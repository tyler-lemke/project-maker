import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ProjectError } from "../src/domain/errors.js";
import { resolveSnapshot, versionPackages } from "../src/setup/resolver.js";
import { registryFixture } from "./setup-fixture.js";

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
};
const records = async (cache: string) =>
  (await readdir(cache)).filter((name) => name.startsWith("metadata-"));

/**
 * The four resolver workers start on the first four package names. Each test
 * holds the other three inside their (uncancellable) transport call, which is
 * the moment immediately before cache persistence.
 */
describe("resolver teardown", () => {
  const first = Object.values(versionPackages).slice(0, 4);

  it("waits for paused siblings after a worker fails, then writes nothing and starts no more work", async () => {
    const f = await registryFixture();
    const cache = await mkdtemp(join(tmpdir(), "pm-teardown-"));
    const gate = deferred();
    const allEntered = deferred();
    const entered = new Set<string>();
    let calls = 0;
    const transport = async (name: string) => {
      calls++;
      entered.add(name);
      if (entered.size === first.length) allEntered.resolve();
      if (name === first[1]) {
        await allEntered.promise;
        throw new ProjectError(
          "REGISTRY_FAILED",
          "Injected worker failure.",
          1,
        );
      }
      await gate.promise; // ignores the abort signal, like a stuck request
      return f.data[name];
    };
    let settled = false;
    const outcome = resolveSnapshot(f.catalog, {
      cache,
      transport,
      sdkTransport: async () => f.sdk.tarball,
    }).then(
      () => "resolved",
      (error: unknown) => error,
    );
    void outcome.then(() => (settled = true));
    await allEntered.promise;
    await pause(100);
    // One worker has failed, but three are still in flight: not settled yet.
    expect(settled).toBe(false);
    gate.resolve();
    expect(await outcome).toMatchObject({ code: "REGISTRY_FAILED" });
    expect(calls).toBe(first.length);
    expect(await records(cache)).toEqual([]);
    // Nothing writes after settlement either.
    await pause(100);
    expect(await records(cache)).toEqual([]);
    // A replacement operation can now run against the same cache.
    const snapshot = await resolveSnapshot(f.catalog, {
      cache,
      transport: f.transport,
      sdkTransport: async () => f.sdk.tarball,
    });
    expect(snapshot.verification).toBe("unverified");
    expect((await records(cache)).length).toBeGreaterThan(first.length);
  });

  it("settles as cancelled only after every in-flight worker returns, without cache writes", async () => {
    const f = await registryFixture();
    const cache = await mkdtemp(join(tmpdir(), "pm-cancel-"));
    const gate = deferred();
    const allEntered = deferred();
    const entered = new Set<string>();
    let calls = 0;
    const controller = new AbortController();
    let settled = false;
    const outcome = resolveSnapshot(f.catalog, {
      cache,
      signal: controller.signal,
      transport: async (name) => {
        calls++;
        entered.add(name);
        if (entered.size === first.length) allEntered.resolve();
        await gate.promise;
        return f.data[name];
      },
      sdkTransport: async () => f.sdk.tarball,
    }).then(
      () => "resolved",
      (error: unknown) => error,
    );
    void outcome.then(() => (settled = true));
    await allEntered.promise;
    controller.abort();
    await pause(100);
    expect(settled).toBe(false);
    gate.resolve();
    expect(await outcome).toMatchObject({ code: "CANCELLED", exitCode: 130 });
    expect(calls).toBe(first.length);
    expect(await records(cache)).toEqual([]);
  });

  it("still reports the first genuine failure when siblings later fail because of the abort", async () => {
    const f = await registryFixture();
    const cache = await mkdtemp(join(tmpdir(), "pm-first-"));
    const outcome = await resolveSnapshot(f.catalog, {
      cache,
      transport: async (name, signal) => {
        if (name === first[0])
          throw new ProjectError("INVALID_METADATA", "First failure.", 1);
        await pause(50);
        signal.throwIfAborted(); // siblings fail with an abort error
        return f.data[name];
      },
    }).catch((error: unknown) => error);
    expect(outcome).toMatchObject({ code: "INVALID_METADATA" });
  });
});
