// Real-terminal acceptance for the built CLI. Spawns `dist/cli/main.js` on a
// pseudo-terminal, drives it with keys, resizes and signals, and records what
// was actually observed. See docs/VALIDATION.md and scripts/terminal-tests/.
//
//   npm run verify:terminal [-- --only <id>] [--backend node-pty|posix-pty]
//
// A scenario that cannot run here is "unavailable", never passed.
import { execFile, spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { Context, Failure, Unavailable } from "./terminal-tests/lib/context.js";
import { loadNodePty, PtyUnavailable } from "./terminal-tests/lib/pty.js";
import { sanitizeTranscript } from "./terminal-tests/lib/session.js";
import {
  coreScenarios,
  type Scenario,
} from "./terminal-tests/scenarios-core.js";
import { opsScenarios } from "./terminal-tests/scenarios-ops.js";

const run = promisify(execFile);
const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const only = flag("--only");
const prefer = (flag("--backend") ?? "auto") as
  "node-pty" | "posix-pty" | "auto";
const output =
  flag("--out") ?? resolve("docs", "terminal-validation-results.json");
const write = !args.includes("--no-write");

type Status = "passed" | "failed" | "unavailable";
interface Result {
  id: string;
  title: string;
  status: Status;
  durationMs: number;
  backend?: string;
  observations: string[];
  actions: string[];
  reason?: string;
  failureScreen?: string;
  failureTranscript?: string;
}

async function version(command: string, argv: string[]): Promise<string> {
  try {
    return (await run(command, argv, { timeout: 5000 })).stdout
      .trim()
      .split("\n")[0]!;
  } catch {
    return "unavailable";
  }
}

const all: Scenario[] = [...coreScenarios, ...opsScenarios];
const selected = only ? all.filter((s) => s.id === only) : all;
if (!selected.length) {
  console.error(
    `No scenario named ${only}. Known: ${all.map((s) => s.id).join(", ")}`,
  );
  process.exit(2);
}

if (!args.includes("--skip-build")) {
  console.log("Building dist/ …");
  const built = spawnSync("npm", ["run", "build"], { stdio: "inherit" });
  if (built.status !== 0) process.exit(built.status ?? 1);
}

const root = await mkdtemp(join(os.tmpdir(), "pm-terminal-"));
const results: Result[] = [];
let backendName = "";
for (const scenario of selected) {
  const started = Date.now();
  const ctx = new Context(root, prefer);
  const result: Result = {
    id: scenario.id,
    title: scenario.title,
    status: "passed",
    durationMs: 0,
    observations: [],
    actions: [],
  };
  process.stdout.write(`• ${scenario.id} … `);
  try {
    const reason = await scenario.requires?.(ctx);
    if (reason) throw new Unavailable(reason);
    await scenario.run(ctx);
  } catch (error) {
    const e = error as Error;
    if (error instanceof Unavailable || error instanceof PtyUnavailable) {
      result.status = "unavailable";
      result.reason = e.message;
    } else {
      result.status = "failed";
      result.reason =
        error instanceof Failure
          ? e.message
          : `Unexpected: ${e.stack ?? e.message}`;
      const last = ctx.sessions.at(-1);
      if (last) {
        result.failureScreen = last.text().split("\n").slice(0, 45).join("\n");
        result.failureTranscript = sanitizeTranscript(last.rawTail(), 3000);
      }
    }
  } finally {
    result.durationMs = Date.now() - started;
    result.observations = ctx.observations;
    result.actions = ctx.sessions.flatMap((s) => s.actions).slice(0, 80);
    result.backend = ctx.backend || undefined;
    if (ctx.backend) backendName = ctx.backend;
    ctx.disposeAll();
  }
  console.log(
    result.status === "passed"
      ? `passed (${result.durationMs} ms)`
      : `${result.status.toUpperCase()}: ${args.includes("--verbose") ? result.reason : result.reason?.split("\n")[0]}`,
  );
  results.push(result);
}
await rm(root, { recursive: true, force: true }).catch(() => undefined);

const nodePty = ((): string => {
  try {
    return loadNodePty().version;
  } catch (error) {
    return `unavailable: ${(error as Error).message.slice(0, 160)}`;
  }
})();
const count = (s: Status) => results.filter((r) => r.status === s).length;
const hostCell = `${os.platform()}-${os.arch()}`;
const document = {
  schemaVersion: 1,
  kind: "terminal-validation",
  date: new Date().toISOString(),
  host: {
    platform: os.platform(),
    arch: os.arch(),
    release: os.release(),
    node: process.version,
    npm: await version("npm", ["--version"]),
    python3: await version("python3", ["--version"]),
    ptyBackend: backendName || "none started",
    nodePty,
    screenModel:
      "built-in minimal VT model (scripts/terminal-tests/lib/screen.ts)",
  },
  summary: {
    passed: count("passed"),
    failed: count("failed"),
    unavailable: count("unavailable"),
  },
  platforms: [
    {
      cell: hostCell,
      status: count("failed")
        ? "failed"
        : count("passed") === selected.length
          ? "passed"
          : "partial",
      note: "Ran on this host.",
    },
    ...(["linux", "win32"] as const)
      .filter((p) => p !== os.platform())
      .map((p) => ({
        cell: p,
        status: "unavailable",
        note: "No such environment was available to run on; this platform is unverified.",
      })),
  ],
  scenarios: results,
};
if (write && !only) {
  await writeFile(output, JSON.stringify(document, null, 2) + "\n");
  console.log(`\nWrote ${output}`);
}
console.log(
  `\n${count("passed")} passed, ${count("failed")} failed, ${count("unavailable")} unavailable on ${hostCell} (${document.host.ptyBackend}).`,
);
process.exit(count("failed") ? 1 : 0);
