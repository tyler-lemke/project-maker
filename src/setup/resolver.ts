import { join } from "node:path";
import { z } from "zod";
import { maxSatisfying, satisfies, valid } from "semver";
import { parseCatalog, type Catalog } from "../domain/catalog.js";
import { ProjectError } from "../domain/errors.js";
import { digest } from "../domain/json.js";
import { ensureCache, readRecord, writeRecord } from "./cache.js";
import {
  parseSnapshot,
  snapshotDigest,
  type AdapterId,
  type Creator,
  type VersionSnapshot,
} from "./contracts.js";
import { adapters } from "./registry.js";
import { boundedDownload, sdkVersions } from "./sdk.js";

export const versionPackages = {
  typescript: "typescript",
  tsx: "tsx",
  vitest: "vitest",
  coverage: "@vitest/coverage-v8",
  eslint: "eslint",
  eslintJs: "@eslint/js",
  typescriptEslint: "typescript-eslint",
  prettier: "prettier",
  nodeTypes: "@types/node",
  reactTypes: "@types/react",
  reactDomTypes: "@types/react-dom",
  react: "react",
  reactDom: "react-dom",
  vite: "vite",
  viteReact: "@vitejs/plugin-react",
  fastify: "fastify",
  pg: "pg",
  expo: "expo",
  reactNative: "react-native",
  reactNativeWeb: "react-native-web",
  expoFileSystem: "expo-file-system",
  safeArea: "react-native-safe-area-context",
  commander: "commander",
  wxt: "wxt",
  valibot: "valibot",
  tauriCli: "@tauri-apps/cli",
  tauriApi: "@tauri-apps/api",
} as const;
// Major support is reviewed in code. Discovery never executes an arbitrary latest creator.
const supportedRanges: Partial<Record<keyof typeof versionPackages, string>> = {
  typescript: ">=5.9.3 <7",
  vite: ">=7.3.6 <9",
  viteReact: ">=5 <7",
  nodeTypes: "^24.0.0",
};
const manifestSchema = z.object({
  name: z.string().optional(),
  version: z.string(),
  engines: z.record(z.string(), z.string()).optional(),
  peerDependencies: z.record(z.string(), z.string()).optional(),
  peerDependenciesMeta: z
    .record(z.string(), z.object({ optional: z.boolean().optional() }))
    .optional(),
  dependencies: z.record(z.string(), z.string()).optional(),
  deprecated: z.string().optional(),
  dist: z.object({ integrity: z.string() }).optional(),
});
const packumentSchema = z.object({
  name: z.string(),
  versions: z.record(z.string(), manifestSchema),
});
type Packument = z.infer<typeof packumentSchema>;
type Manifest = z.infer<typeof manifestSchema>;
export interface ResolveOptions {
  cache?: string;
  offline?: boolean;
  refresh?: boolean;
  now?: Date;
  node?: string;
  adapters?: AdapterId[];
  features?: string[];
  pins?: Record<string, string>;
  signal?: AbortSignal;
  transport?: (name: string, signal: AbortSignal) => Promise<unknown>;
  sdkTransport?: (version: string, signal: AbortSignal) => Promise<Uint8Array>;
  onProgress?: (message: string) => void;
}
async function registryMetadata(
  name: string,
  signal: AbortSignal,
): Promise<unknown> {
  const response = await fetch(
    `https://registry.npmjs.org/${encodeURIComponent(name)}`,
    {
      headers: { Accept: "application/vnd.npm.install-v1+json" },
      credentials: "omit",
      signal,
    },
  );
  if (!response.ok || !response.body)
    throw new ProjectError(
      "REGISTRY_FAILED",
      `Registry metadata failed for ${name} (HTTP ${response.status}).`,
      1,
    );
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 32 * 1024 * 1024)
        throw new ProjectError(
          "METADATA_TOO_LARGE",
          `Registry metadata exceeds 32 MiB: ${name}.`,
          1,
        );
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ProjectError(
      "INVALID_METADATA",
      `Malformed registry metadata for ${name}.`,
      1,
    );
  }
}
export function bundledSnapshot(catalog: Catalog): VersionSnapshot {
  const snapshot: VersionSnapshot = {
    schemaVersion: 1,
    kind: "version-snapshot",
    id: "0".repeat(64),
    checkedAt:
      new Date(`${catalog.revision}T00:00:00.000Z`).toString() ===
      "Invalid Date"
        ? new Date(0).toISOString()
        : new Date(`${catalog.revision}T00:00:00.000Z`).toISOString(),
    source: "bundled",
    catalog: structuredClone(catalog),
    creators: adapters.flatMap((a) =>
      a.creator?.version && a.creator.integrity
        ? [
            {
              adapter: a.id as Creator["adapter"],
              package: a.creator.package,
              version: a.creator.version,
              entrypoint: a.creator.entrypoint,
              template: a.creator.template,
              integrity: a.creator.integrity,
              engines: {},
            },
          ]
        : [],
    ),
    packages: [],
    verification: "unverified",
  };
  snapshot.id = snapshotDigest(snapshot);
  return snapshot;
}
export async function resolveSnapshot(
  input: Catalog,
  options: ResolveOptions = {},
): Promise<VersionSnapshot> {
  const root = await ensureCache(options.cache);
  const now = options.now ?? new Date();
  const signal = AbortSignal.any([
    AbortSignal.timeout(60_000),
    ...(options.signal ? [options.signal] : []),
  ]);
  const metadata = new Map<string, Packument>();
  const dates: number[] = [];
  let fetched = false;
  const requested = adapters.filter(
    (a) => !options.adapters || options.adapters.includes(a.id),
  );
  const extraNames = [
    ...(requested.some((a) => a.id === "next")
      ? ["next", "eslint-config-next"]
      : []),
    ...(options.features?.includes("auth") ||
    options.features?.includes("uploads")
      ? ["better-auth", "auth"]
      : []),
  ];
  const names = [
    ...Object.values(versionPackages),
    "expo-template-blank-typescript",
    ...requested.flatMap((a) => (a.creator ? [a.creator.package] : [])),
    ...extraNames,
  ];
  const interrupted = (): ProjectError =>
    options.signal?.aborted
      ? new ProjectError("CANCELLED", "Version resolution cancelled.", 130)
      : new ProjectError(
          "RESOLVE_TIMEOUT",
          "Version resolution exceeded its 60 second limit.",
          1,
        );
  // Cache writes are not abortable, so every one is preceded by this check.
  const live = (): void => {
    if (signal.aborted) throw interrupted();
  };
  live();
  // The first failure aborts siblings through `workers`; `stop` is what every
  // worker observes. Settlement below waits for every worker, including one
  // that is mid-write, so no cache write can outlive this call.
  const workers = new AbortController();
  const stop = AbortSignal.any([signal, workers.signal]);
  let cursor = 0;
  let failure: { error: unknown } | undefined;
  const work = async (): Promise<void> => {
    try {
      while (!stop.aborted && cursor < names.length) {
        const name = names[cursor++];
        if (!name) continue;
        const path = join(root, `metadata-${digest(name)}.json`);
        const cachedRaw = await readRecord(path, 32 * 1024 * 1024);
        const cachedResult = z
          .strictObject({
            schemaVersion: z.literal(1),
            kind: z.literal("package-metadata"),
            checkedAt: z.iso.datetime(),
            data: packumentSchema,
          })
          .safeParse(cachedRaw);
        if (cachedRaw !== undefined && !cachedResult.success)
          throw new ProjectError(
            "INVALID_METADATA",
            `Invalid cached metadata for ${name}.`,
            1,
          );
        const cached = cachedResult.success ? cachedResult.data : undefined;
        const age = cached?.checkedAt
          ? now.getTime() - Date.parse(cached.checkedAt)
          : Infinity;
        const useCache =
          !options.refresh && cached && age >= 0 && age <= 24 * 60 * 60 * 1000;
        if (options.offline && !cached)
          throw new ProjectError(
            "METADATA_UNAVAILABLE",
            `No cached metadata for ${name}. Run catalog refresh online, or use the bundled snapshot.`,
            1,
          );
        let raw: unknown = cached?.data;
        if (!options.offline && !useCache) {
          // Never begin a request once a sibling failed or the caller cancelled.
          if (stop.aborted) break;
          options.onProgress?.(`Resolve ${name}`);
          raw = await (options.transport ?? registryMetadata)(
            name,
            AbortSignal.any([stop, AbortSignal.timeout(10_000)]),
          );
          fetched = true;
        }
        const parsed = packumentSchema.safeParse(raw);
        if (!parsed.success || parsed.data.name !== name)
          throw new ProjectError(
            "INVALID_METADATA",
            `Invalid registry metadata for ${name}.`,
            1,
          );
        if (!options.offline && !useCache) {
          // A sibling failure or cancellation while this request was in flight
          // must not be followed by a later cache write.
          if (stop.aborted) break;
          await writeRecord(path, {
            schemaVersion: 1,
            kind: "package-metadata",
            checkedAt: now.toISOString(),
            data: parsed.data,
          });
        }
        metadata.set(name, parsed.data);
        dates.push(
          !options.offline && !useCache
            ? now.getTime()
            : Date.parse(cached!.checkedAt),
        );
      }
    } catch (error) {
      failure ??= { error };
      workers.abort();
    }
  };
  await Promise.allSettled(Array.from({ length: 4 }, work));
  if (failure)
    throw options.signal?.aborted && !(failure.error instanceof ProjectError)
      ? interrupted()
      : failure.error;
  live();
  const catalog = parseCatalog(structuredClone(input));
  const selected = new Map<string, Manifest>();
  for (const [key, name] of Object.entries(versionPackages)) {
    const current = input.versions[key as keyof typeof versionPackages];
    const range =
      supportedRanges[key as keyof typeof versionPackages] ?? `^${current}`;
    const packument = metadata.get(name)!;
    const candidates = Object.keys(packument.versions).filter(
      (v) =>
        /^\d+\.\d+\.\d+$/.test(v) &&
        valid(v) &&
        !packument.versions[v]?.deprecated,
    );
    const pin = options.pins?.[key];
    if (pin && !satisfies(pin, range))
      throw new ProjectError(
        "UNSUPPORTED_POLICY_PIN",
        `${name}@${pin} is outside the reviewed ${range} support range.`,
      );
    const chosen = maxSatisfying(candidates, pin ?? range);
    if (!chosen)
      throw new ProjectError(
        "NO_SUPPORTED_VERSION",
        `No supported stable ${name} version matches ${range}.`,
        1,
      );
    const manifest = packument.versions[chosen]!;
    catalog.versions[key as keyof typeof versionPackages] = chosen;
    selected.set(name, manifest);
  }
  const expo = selected.get("expo")!;
  if (!expo.dist?.integrity)
    throw new ProjectError(
      "SDK_GROUP_UNAVAILABLE",
      "Selected Expo package needs registry integrity metadata.",
      1,
    );
  const sdkPath = join(
    root,
    `sdk-${digest(expo.version + expo.dist.integrity)}.json`,
  );
  const cachedSdkRaw = await readRecord(sdkPath);
  const cachedSdkResult = z
    .strictObject({
      schemaVersion: z.literal(1),
      kind: z.literal("expo-sdk-group"),
      version: z.string(),
      integrity: z.string(),
      pins: z.record(z.string(), z.string().max(200)),
    })
    .safeParse(cachedSdkRaw);
  if (cachedSdkRaw !== undefined && !cachedSdkResult.success)
    throw new ProjectError(
      "INVALID_SDK_GROUP",
      "Invalid cached Expo dependency group.",
      1,
    );
  const cachedSdk = cachedSdkResult.success ? cachedSdkResult.data : undefined;
  let pins: Record<string, string>;
  if (
    cachedSdk?.version === expo.version &&
    cachedSdk.integrity === expo.dist.integrity &&
    cachedSdk.pins
  )
    pins = cachedSdk.pins;
  else {
    if (options.offline)
      throw new ProjectError(
        "SDK_GROUP_UNAVAILABLE",
        `No cached dependency group for Expo ${expo.version}. Refresh online first.`,
        1,
      );
    live();
    options.onProgress?.(`Read dependency group from Expo ${expo.version}`);
    const tarball = await (options.sdkTransport
      ? options.sdkTransport(expo.version, signal)
      : boundedDownload(
          `https://registry.npmjs.org/expo/-/expo-${expo.version}.tgz`,
          signal,
          16 * 1024 * 1024,
        ));
    pins = sdkVersions(tarball, expo.dist.integrity);
    live();
    await writeRecord(sdkPath, {
      schemaVersion: 1,
      kind: "expo-sdk-group",
      version: expo.version,
      integrity: expo.dist.integrity,
      pins,
    });
  }
  for (const key of [
    "react",
    "reactDom",
    "reactNative",
    "reactNativeWeb",
    "expoFileSystem",
    "safeArea",
  ] as const) {
    const name = versionPackages[key];
    const range = pins[name];
    const packument = metadata.get(name)!;
    const chosen = range
      ? maxSatisfying(
          Object.keys(packument.versions).filter(
            (v) =>
              /^\d+\.\d+\.\d+$/.test(v) && !packument.versions[v]?.deprecated,
          ),
          range,
        )
      : undefined;
    if (!chosen)
      throw new ProjectError(
        "SDK_GROUP_UNAVAILABLE",
        `Expo ${expo.version} requires ${name} ${range ?? "(missing SDK metadata)"}; no matching stable version is available.`,
        1,
      );
    catalog.versions[key] = chosen;
    selected.set(name, packument.versions[chosen]!);
  }
  if (catalog.versions.reactDom !== catalog.versions.react)
    throw new ProjectError(
      "REACT_GROUP_CONFLICT",
      "React and React DOM must match exactly.",
      1,
    );
  const coverage = metadata.get(versionPackages.coverage)!.versions[
    catalog.versions.vitest
  ];
  if (!coverage)
    throw new ProjectError(
      "COVERAGE_MISMATCH",
      "Vitest and its coverage provider need one matching supported version.",
      1,
    );
  catalog.versions.coverage = catalog.versions.vitest;
  selected.set(versionPackages.coverage, coverage);
  const creators: Creator[] = [];
  for (const adapter of requested) {
    if (!adapter.creator) continue;
    const packument = metadata.get(adapter.creator.package)!;
    const version = maxSatisfying(
      Object.keys(packument.versions).filter(
        (v) => /^\d+\.\d+\.\d+$/.test(v) && !packument.versions[v]?.deprecated,
      ),
      adapter.creator.range,
    );
    const manifest = version ? packument.versions[version] : undefined;
    if (!version || !manifest?.dist?.integrity)
      throw new ProjectError(
        "CREATOR_UNAVAILABLE",
        `No supported ${adapter.creator.package} package with integrity metadata.`,
        1,
      );
    if (
      manifest.engines?.node &&
      !satisfies(options.node ?? process.versions.node, manifest.engines.node)
    )
      throw new ProjectError(
        "NODE_INCOMPATIBLE",
        `${adapter.creator.package}@${version} requires Node ${manifest.engines.node}.`,
      );
    let template = adapter.creator.template;
    let templateIntegrity: string | undefined;
    if (adapter.id === "expo") {
      const templates = metadata.get("expo-template-blank-typescript")!;
      const templateVersion = maxSatisfying(
        Object.keys(templates.versions).filter(
          (v) =>
            /^\d+\.\d+\.\d+$/.test(v) &&
            !templates.versions[v]?.deprecated &&
            Boolean(templates.versions[v]?.dependencies?.expo) &&
            satisfies(expo.version, templates.versions[v]!.dependencies!.expo!),
        ),
        `^${expo.version.split(".")[0]}.0.0`,
      );
      templateIntegrity = templateVersion
        ? templates.versions[templateVersion]?.dist?.integrity
        : undefined;
      if (!templateVersion || !templateIntegrity)
        throw new ProjectError(
          "TEMPLATE_UNAVAILABLE",
          `No integrity-pinned TypeScript template supports Expo ${expo.version}.`,
          1,
        );
      template = `expo-template-blank-typescript@${templateVersion}`;
    }
    creators.push({
      adapter: adapter.id as Creator["adapter"],
      package: adapter.creator.package,
      version,
      integrity: manifest.dist.integrity,
      entrypoint: adapter.creator.entrypoint,
      template,
      ...(templateIntegrity ? { templateIntegrity } : {}),
      engines: manifest.engines ?? {},
    });
  }
  const extras: Record<string, string> = {};
  for (const name of extraNames) {
    const packument = metadata.get(name)!;
    const range =
      name === "next" || name === "eslint-config-next"
        ? ">=16.3.8 <17"
        : "^1.6.0";
    const version =
      name === "eslint-config-next" && extras.next
        ? extras.next
        : maxSatisfying(
            Object.keys(packument.versions).filter(
              (v) =>
                /^\d+\.\d+\.\d+$/.test(v) && !packument.versions[v]?.deprecated,
            ),
            range,
          );
    const manifest = version ? packument.versions[version] : undefined;
    if (!version || !manifest?.dist?.integrity)
      throw new ProjectError(
        "EXTRA_UNAVAILABLE",
        `No supported ${name} version with integrity metadata.`,
        1,
      );
    extras[name] = version;
    selected.set(name, manifest);
  }
  for (const [key, pin] of Object.entries(options.pins ?? {}))
    if (catalog.versions[key as keyof typeof versionPackages] !== pin)
      throw new ProjectError(
        "POLICY_GROUP_CONFLICT",
        `Policy pin ${key}@${pin} conflicts with a compatible dependency group.`,
      );
  for (const [name, manifest] of selected) {
    if (
      manifest.engines?.node &&
      !satisfies(options.node ?? process.versions.node, manifest.engines.node)
    )
      throw new ProjectError(
        "NODE_INCOMPATIBLE",
        `${name}@${manifest.version} requires Node ${manifest.engines.node}.`,
      );
    for (const [peer, range] of Object.entries(
      manifest.peerDependencies ?? {},
    )) {
      const peerManifest = selected.get(peer);
      if (peerManifest && !satisfies(peerManifest.version, range))
        throw new ProjectError(
          "PEER_CONFLICT",
          `${name}@${manifest.version} requires ${peer} ${range}; selected ${peerManifest.version}.`,
          1,
        );
      // Transitive/auto-installed peers are checked against the installed lock.
      // A metadata candidate never claims those dependencies have been verified.
    }
  }
  const snapshot: VersionSnapshot = {
    schemaVersion: 1,
    kind: "version-snapshot",
    id: "0".repeat(64),
    checkedAt: new Date(Math.min(...dates)).toISOString(),
    source: fetched ? "registry" : "cache",
    catalog: parseCatalog(catalog),
    creators,
    packages: [...selected].map(([name, p]) => ({
      name,
      version: p.version,
      engines: p.engines ?? {},
      peers: p.peerDependencies ?? {},
      ...(p.dist?.integrity ? { integrity: p.dist.integrity } : {}),
    })),
    sdk: { version: expo.version, integrity: expo.dist.integrity, pins },
    ...(extraNames.length ? { extras } : {}),
    verification: "unverified",
  };
  snapshot.id = snapshotDigest(snapshot);
  return parseSnapshot(snapshot);
}
