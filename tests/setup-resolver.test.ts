import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bundledSnapshot, resolveSnapshot } from "../src/setup/resolver.js";
import { sdkVersions } from "../src/setup/sdk.js";
import { registryFixture } from "./setup-fixture.js";

describe("compatible discovery", () => {
  it("freezes exact compatible pins, ignores unsupported/prerelease versions and preserves cache dates", async () => {
    const fixture = await registryFixture();
    const cache = await mkdtemp(join(tmpdir(), "pm-resolve-"));
    fixture.data.vite!.versions["99.0.0"] = { version: "99.0.0" };
    fixture.data.vite!.versions["7.99.0-beta.1"] = { version: "7.99.0-beta.1" };
    const now = new Date("2026-10-04T00:00:00Z");
    const snapshot = await resolveSnapshot(fixture.catalog, {
      cache,
      now,
      transport: fixture.transport,
      sdkTransport: async () => fixture.sdk.tarball,
    });
    expect(snapshot.catalog.versions).toEqual(fixture.catalog.versions);
    expect(snapshot.verification).toBe("unverified");
    expect(snapshot.sdk?.pins.react).toBe(fixture.catalog.versions.react);
    let requests = 0;
    const cached = await resolveSnapshot(fixture.catalog, {
      cache,
      now: new Date("2026-10-04T12:00:00Z"),
      transport: async () => {
        requests++;
        throw new Error("Unexpected request");
      },
    });
    expect(requests).toBe(0);
    expect(cached.checkedAt).toBe(snapshot.checkedAt);
    const offline = await resolveSnapshot(fixture.catalog, {
      cache,
      offline: true,
      now: new Date("2030-01-01T00:00:00Z"),
    });
    expect(offline.checkedAt).toBe(snapshot.checkedAt);
    expect(offline.source).toBe("cache");
    expect(bundledSnapshot(fixture.catalog).catalog).not.toBe(fixture.catalog);
  });
  it("rejects missing cache, bad engines, peers and metadata without changing a verified pointer", async () => {
    const f = await registryFixture();
    const cache = await mkdtemp(join(tmpdir(), "pm-reject-"));
    await expect(
      resolveSnapshot(f.catalog, { cache, offline: true }),
    ).rejects.toThrow(/cached metadata/);
    f.data.fastify!.versions[f.catalog.versions.fastify]!.engines = {
      node: ">=99",
    };
    await expect(
      resolveSnapshot(f.catalog, {
        cache,
        refresh: true,
        transport: f.transport,
        sdkTransport: async () => f.sdk.tarball,
      }),
    ).rejects.toThrow(/requires Node/);
    f.data.fastify!.versions[f.catalog.versions.fastify]!.engines = {
      node: ">=24",
    };
    f.data["@vitejs/plugin-react"]!.versions[
      f.catalog.versions.viteReact
    ]!.peerDependencies = { vite: "^99" };
    await expect(
      resolveSnapshot(f.catalog, {
        cache,
        refresh: true,
        transport: f.transport,
        sdkTransport: async () => f.sdk.tarball,
      }),
    ).rejects.toThrow(/requires vite/);
    await expect(
      resolveSnapshot(f.catalog, {
        cache,
        refresh: true,
        transport: async () => ({ name: "wrong", versions: {} }),
      }),
    ).rejects.toThrow(/metadata/);
    await expect(readFile(join(cache, "verified.json"))).rejects.toThrow();
  });
  it("authenticates Expo's own SDK dependency group and refuses tampering", async () => {
    const f = await registryFixture();
    expect(sdkVersions(f.sdk.tarball, f.sdk.integrity).react).toBe(
      f.catalog.versions.react,
    );
    const corrupted = Buffer.from(f.sdk.tarball);
    corrupted[5] = (corrupted[5] ?? 0) ^ 1;
    expect(() => sdkVersions(corrupted, f.sdk.integrity)).toThrow(/integrity/);
  });
});
