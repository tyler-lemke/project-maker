import {
  catalogDigest,
  GENERATOR_VERSION,
  type Catalog,
  type QualityTier,
  type Rule,
} from "./catalog.js";
import { ProjectError } from "./errors.js";
import { parseProfile, type Profile } from "./profile.js";

export type Topology = "thin" | "modular" | "microservices" | "client";
export type Storage = "sqlite" | "postgres" | "browser" | "device" | "file";
export type Hosting = "local" | "managed" | "aws";
export interface Decision {
  category: string;
  value: string;
  ruleId: string;
  reason: string;
  source: string;
}
export interface Recommendation {
  schemaVersion: 1;
  generatorVersion: string;
  profile: Profile;
  catalog: { id: string; revision: string; digest: string };
  recipe: string;
  stack: string[];
  topology: Topology;
  storage: Storage;
  localStorage: Storage;
  hosting: Hosting;
  qualityTier: QualityTier;
  tooling: string[];
  decisions: Decision[];
  considerations: string[];
}

function matches(rule: Rule, values: Record<string, string | number>): boolean {
  return rule.when.every(({ field, op, value }) => {
    const actual = values[field];
    if (op === "in")
      return Array.isArray(value) && value.includes(actual as never);
    if (op === "eq") return actual === value;
    if (typeof actual !== "number" || typeof value !== "number") return false;
    return op === "gte" ? actual >= value : actual <= value;
  });
}

/** Applications without a server: what they store, how they are named and where the reasons come from. */
interface ClientKind {
  recipe: string;
  stack: string[];
  topology: Topology;
  storage: Storage;
  topologySource: string;
  storageSource: string;
  storageReason?: string;
  /** Tools this application type adds beyond the shared TypeScript set. */
  tooling?: (tier: QualityTier) => string[];
}
const clientKinds: Record<
  Exclude<Profile["app"], "web" | "api">,
  ClientKind
> = {
  mobile: {
    recipe: "mobile-expo",
    stack: ["Expo", "React Native", "TypeScript"],
    topology: "client",
    storage: "device",
    topologySource: "https://docs.expo.dev/",
    storageSource: "https://docs.expo.dev/versions/latest/sdk/filesystem/",
  },
  static: {
    recipe: "static-react",
    stack: ["React", "Vite", "TypeScript"],
    topology: "client",
    storage: "browser",
    topologySource: "https://vite.dev/guide/",
    storageSource: "https://nodejs.org/docs/latest-v24.x/api/fs.html",
  },
  cli: {
    recipe: "cli-typescript",
    stack: ["Node.js", "TypeScript"],
    topology: "thin",
    storage: "file",
    topologySource: "https://vite.dev/guide/",
    storageSource: "https://nodejs.org/docs/latest-v24.x/api/fs.html",
  },
  extension: {
    recipe: "extension-wxt",
    stack: ["WXT", "TypeScript", "Valibot"],
    topology: "client",
    storage: "browser",
    topologySource: "https://wxt.dev/guide/",
    storageSource:
      "https://developer.chrome.com/docs/extensions/reference/api/storage",
    storageReason:
      "The working sample persists in extension storage for this browser profile. Sharing across devices or people requires a backend API.",
  },
  desktop: {
    recipe: "desktop-tauri",
    stack: ["Tauri 2", "Rust", "TypeScript"],
    topology: "client",
    storage: "file",
    topologySource: "https://v2.tauri.app/start/",
    storageSource:
      "https://v2.tauri.app/reference/javascript/api/namespacepath/",
    storageReason:
      "The working sample persists tasks as an atomically replaced JSON file in the operating system's app-data folder. Sharing across devices or people requires a backend API.",
    tooling: (tier) => [
      "cargo test",
      ...(tier === "prototype" ? [] : ["Clippy", "rustfmt"]),
      ...(tier === "production" || tier === "rigorous"
        ? ["Strict Clippy lints"]
        : []),
      ...(tier === "rigorous" ? ["cargo audit"] : []),
    ],
  },
};

const topologyLabels: Record<Topology, string> = {
  thin: "Thin monolith",
  modular: "Modular monolith",
  microservices: "Microservices",
  client: "Client application",
};
export { topologyLabels };

export function recommend(input: Profile, catalog: Catalog): Recommendation {
  const profile = parseProfile(input, catalog.defaultProfile);
  const server = profile.app === "web" || profile.app === "api";
  const decisions: Decision[] = [];
  const values: Record<string, string | number> = { ...profile };
  const resolve = (
    category: Rule["category"],
    baseline: string,
    reason: string,
    source: string,
  ): string => {
    const rules = catalog.rules.filter(
      (r) => r.category === category && matches(r, values),
    );
    const rule = rules.at(-1);
    const value = rule?.value ?? baseline;
    decisions.push({
      category,
      value,
      ruleId: rule?.id ?? "catalog-baseline",
      reason: rule?.reason ?? reason,
      source: rule?.source ?? source,
    });
    return value;
  };
  const override = (category: string, value: string, reason: string) => {
    const index = decisions.findIndex((d) => d.category === category);
    decisions[index] = {
      category,
      value,
      ruleId: "user-override",
      reason,
      source:
        "https://docs.aws.amazon.com/AmazonECS/latest/developerguide/Welcome.html",
    };
  };

  let hosting = resolve(
    "hosting",
    catalog.defaults.hosting,
    "Start locally with portable deployment instructions; add a host when needed.",
    "https://docs.docker.com/get-started/",
  ) as Hosting;
  if (profile.cloud !== "auto") {
    hosting = profile.cloud;
    override(
      "hosting",
      hosting,
      "Your explicit hosting preference takes precedence over catalog defaults.",
    );
  }
  values.hosting = hosting;
  const client = server
    ? undefined
    : clientKinds[profile.app as keyof typeof clientKinds];
  let topology = (
    client
      ? client.topology
      : resolve(
          "topology",
          catalog.defaults.topology,
          "One deployment keeps operational overhead small while the product takes shape.",
          "https://fastify.dev/docs/latest/Guides/Getting-Started/",
        )
  ) as Topology;
  if (profile.architecture !== "auto") {
    topology = profile.architecture;
    override(
      "topology",
      topology,
      topology === "microservices"
        ? "You chose independent services. Tasks and activity own separate persistence; plan operational ownership before deployment."
        : "Your explicit architecture preference takes precedence over catalog rules.",
    );
  }
  values.topology = topology;
  let storage = (
    client
      ? client.storage
      : resolve(
          "storage",
          catalog.defaults.storage,
          "SQLite gives a small single-instance app real persistence with minimal operations.",
          "https://nodejs.org/docs/latest-v24.x/api/sqlite.html",
        )
  ) as Storage;
  if (client) {
    if (profile.architecture !== "auto")
      throw new ProjectError(
        "UNSUPPORTED_COMBINATION",
        `${profile.app} starters do not generate server topologies. Use --architecture auto, or generate a separate API.`,
      );
    if (hosting === "aws")
      throw new ProjectError(
        "UNSUPPORTED_COMBINATION",
        `AWS deployment guidance is available for web/API starters. Use local or managed for ${profile.app}.`,
      );
    topology = client.topology;
    storage = client.storage;
    decisions.splice(
      1,
      decisions.length - 1,
      {
        category: "topology",
        value: topology,
        ruleId: "client-capability",
        reason:
          "This starter has no server. Backend domain ownership remains a separate design decision.",
        source: client.topologySource,
      },
      {
        category: "storage",
        value: storage,
        ruleId: "local-persistence",
        reason:
          client.storageReason ??
          "The working sample persists locally. Multi-device sharing requires a backend API.",
        source: client.storageSource,
      },
    );
  } else if (storage === "sqlite" && hosting !== "local") {
    throw new ProjectError(
      "UNSUPPORTED_COMBINATION",
      "This catalog selects SQLite with shared/cloud hosting. Add a PostgreSQL storage rule for effective managed/aws hosting, or choose --cloud local.",
    );
  }

  const qualityTier =
    catalog.qualityTiers.filter((t) => t.min <= profile.quality).at(-1)?.id ??
    "prototype";
  const tooling = ["TypeScript strict", "Vitest", "npm"];
  if (qualityTier !== "prototype") tooling.push("ESLint", "Prettier");
  if (qualityTier === "production" || qualityTier === "rigorous")
    tooling.push("Strict lint rules");
  if (qualityTier === "rigorous")
    tooling.push("Domain coverage gate", "Architecture boundary check");
  if (server) tooling.push("Environment validation");
  if (client?.tooling) tooling.push(...client.tooling(qualityTier));
  const considerations = [
    "Customer count and data volume are planning inputs, not throughput guarantees. Benchmark the real workload before scaling.",
  ];
  if (topology === "microservices")
    considerations.push(
      "Independent services add network failures, separate releases and data ownership. Activity is a separate journal, not an automatic transactional task event stream.",
    );
  if (storage === "postgres")
    considerations.push(
      "Local development starts with SQLite. Set DATABASE_URL to activate PostgreSQL; configured connection failures never fall back to SQLite.",
    );
  if (profile.dataGB >= 100)
    considerations.push(
      "Plan indexes, query plans, retention, backups and recovery drills before importing a large dataset.",
    );
  if (!server && (profile.dataGB >= 20 || profile.users >= 10000))
    considerations.push(
      "This client/local starter does not implement server storage or shared accounts. Generate an API starter when you need synchronization.",
    );
  if (qualityTier === "prototype")
    considerations.push(
      "Prototype tooling is deliberately small; input validation and behavior tests remain enabled.",
    );
  if (server)
    considerations.push(
      "The sample API is unauthenticated and binds locally by default. Add authorization before exposing private or multi-user data.",
    );
  const recipe =
    client?.recipe ??
    `${profile.app}-${topology === "microservices" ? "services" : topology}`;
  const stack = client
    ? [...client.stack]
    : profile.app === "web"
      ? ["React", "Vite", "Fastify", "TypeScript"]
      : ["Fastify", "TypeScript"];
  return {
    schemaVersion: 1,
    generatorVersion: GENERATOR_VERSION,
    profile,
    catalog: {
      id: catalog.id,
      revision: catalog.revision,
      digest: catalogDigest(catalog),
    },
    recipe,
    stack,
    topology,
    storage,
    localStorage: server ? "sqlite" : storage,
    hosting,
    qualityTier,
    tooling,
    decisions,
    considerations,
  };
}
