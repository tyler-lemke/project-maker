import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { loadCatalog } from "../src/domain/catalog.js";
import { DEFAULT_PROFILE } from "../src/domain/profile.js";
import { adapters } from "../src/setup/registry.js";
import { setupPlan } from "../src/setup/planner.js";
import { versionPackages } from "../src/setup/resolver.js";

export function sdkArchive(pins: Record<string, string>): {
  tarball: Buffer;
  integrity: string;
} {
  const content = Buffer.from(JSON.stringify(pins));
  const header = Buffer.alloc(512);
  header.write("package/bundledNativeModules.json");
  header.write("0000644\0", 100);
  header.write("0000000\0", 108);
  header.write("0000000\0", 116);
  header.write(content.length.toString(8).padStart(11, "0") + "\0", 124);
  header.write("00000000000\0", 136);
  header.fill(32, 148, 156);
  header[156] = 48;
  header.write(
    header
      .reduce((sum, byte) => sum + byte, 0)
      .toString(8)
      .padStart(6, "0") + "\0 ",
    148,
  );
  const tarball = gzipSync(
    Buffer.concat([
      header,
      content,
      Buffer.alloc((512 - (content.length % 512)) % 512),
      Buffer.alloc(1024),
    ]),
  );
  return {
    tarball,
    integrity: `sha512-${createHash("sha512").update(tarball).digest("base64")}`,
  };
}
export async function registryFixture() {
  const catalog = await loadCatalog();
  const pins = Object.fromEntries(
    (
      [
        "react",
        "reactDom",
        "reactNative",
        "reactNativeWeb",
        "expoFileSystem",
        "safeArea",
      ] as const
    ).map((key) => [versionPackages[key], catalog.versions[key]]),
  );
  const sdk = sdkArchive(pins);
  const data: Record<
    string,
    { name: string; versions: Record<string, Record<string, unknown>> }
  > = {};
  for (const [key, name] of Object.entries(versionPackages)) {
    const version = catalog.versions[key as keyof typeof versionPackages];
    data[name] = {
      name,
      versions: {
        [version]: {
          name,
          version,
          engines: { node: ">=24" },
          dist: {
            integrity: name === "expo" ? sdk.integrity : "sha512-Zml4dHVyZQ==",
          },
        },
      },
    };
  }
  for (const adapter of adapters)
    if (adapter.creator) {
      const c = adapter.creator;
      const version = c.version ?? "16.3.8";
      data[c.package] = {
        name: c.package,
        versions: {
          [version]: {
            name: c.package,
            version,
            dist: { integrity: c.integrity ?? "sha512-Zml4dHVyZQ==" },
          },
        },
      };
    }
  const templateVersion = `${catalog.versions.expo.split(".")[0]}.0.0`;
  data["expo-template-blank-typescript"] = {
    name: "expo-template-blank-typescript",
    versions: {
      [templateVersion]: {
        version: templateVersion,
        dependencies: { expo: `^${catalog.versions.expo}` },
        dist: { integrity: "sha512-Zml4dHVyZQ==" },
      },
    },
  };
  for (const name of ["next", "eslint-config-next"])
    data[name] = {
      name,
      versions: {
        "16.3.8": {
          name,
          version: "16.3.8",
          dist: { integrity: "sha512-Zml4dHVyZQ==" },
        },
      },
    };
  return { catalog, data, sdk, transport: async (name: string) => data[name] };
}
export const fixturePlan = async () =>
  setupPlan({ ...DEFAULT_PROFILE }, await loadCatalog());
