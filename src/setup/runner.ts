import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdtemp,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";
import { delimiter, dirname, join, resolve } from "node:path";
import { satisfies } from "semver";
import { ProjectError } from "../domain/errors.js";
import { readJson } from "../domain/json.js";
import { ensureCache } from "./cache.js";
import type { Creator, Runtime } from "./contracts.js";
import { adapterFor } from "./registry.js";

export interface PhaseResult {
  phase: string;
  argv: string[];
  status: "passed" | "failed" | "cancelled" | "timeout";
  durationMs: number;
  exitCode: number | null;
  output: string;
  /** Present when the child was not observed to close after termination was requested. */
  shutdown?: "uncertain";
}
/** Presentation notifications from the runner. Observers must not throw; if one does, it is isolated. */
export type RunnerEvent =
  | { type: "phase.started"; phase: string }
  | {
      type: "phase.output";
      phase: string;
      stream: "stdout" | "stderr";
      chunk: Buffer;
    }
  | { type: "phase.finished"; phase: string; result: PhaseResult };
/**
 * Code-owned awaited lifecycle gates, separate from observers. `beforePhase`
 * runs before spawn; a rejection prevents the spawn and is not a child
 * failure. `afterPhase` runs after the child closed and must not throw: its
 * failures belong to the gate owner and never change the observed outcome.
 * `resource` records an allocated owned path before dependent work starts.
 */
export interface LifecycleGates {
  beforePhase?: (phase: string) => Promise<void>;
  afterPhase?: (result: PhaseResult) => Promise<void>;
  resource?: (role: AllocationRole, path: string) => Promise<void>;
}
export type AllocationRole =
  "creator-context" | "source-staging" | "npm-config";
export interface RunnerOptions {
  cache?: string;
  npmCache?: string;
  verificationEnv?: Record<string, string>;
  env?: NodeJS.ProcessEnv;
  offline?: boolean;
  /** The npm identity validated for this operation; read fresh when omitted. */
  npm?: NpmIdentity;
  signal?: AbortSignal;
  /** Aborting this requests immediate child termination (SIGKILL / taskkill). */
  forceSignal?: AbortSignal;
  timeoutMs?: number;
  onPhase?: (result: PhaseResult) => void;
  onEvent?: (event: RunnerEvent) => void;
  gates?: LifecycleGates;
  /** Exact supplied values redacted from every captured output. */
  secrets?: readonly string[];
}
export function sanitizeLog(
  value: string,
  secrets: readonly string[] = [],
): string {
  let text = value;
  // Longest first so a secret containing another is replaced whole.
  for (const secret of [...secrets].sort((x, y) => y.length - x.length))
    if (secret) text = text.split(secret).join("[redacted]");
  // ANSI escape sequences are intentionally matched to keep logs plain.
  return (
    text
      // eslint-disable-next-line no-control-regex
      .replace(/\u001b\[[0-9;]*[A-Za-z]/g, "")
      .replace(
        /((?:https?|postgres(?:ql)?):\/\/)[^\s/@:]+:[^\s/@]+@/gi,
        "$1[redacted]@",
      )
      .replace(
        /((?:token|password|secret|authorization|api[_-]?key)\s*[:=]\s*)[^\s,;]+/gi,
        "$1[redacted]",
      )
      .replace(
        /\b(?:npm_[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{20,})\b/g,
        "[redacted]",
      )
  );
}
const isolate = <T>(fn: ((value: T) => void) | undefined, value: T): void => {
  try {
    fn?.(value);
  } catch {
    /* A presentation observer cannot change an engine outcome. */
  }
};
/** The runner never accepts a shell command, catalog hook, or arbitrary executable. */
export async function runNode(
  phase: string,
  args: string[],
  cwd: string,
  options: RunnerOptions & { env?: NodeJS.ProcessEnv } = {},
): Promise<PhaseResult> {
  if (options.signal?.aborted)
    throw new ProjectError("CANCELLED", "Setup cancelled.", 130);
  await options.gates?.beforePhase?.(phase);
  if (options.signal?.aborted)
    throw new ProjectError("CANCELLED", "Setup cancelled.", 130);
  isolate(options.onEvent, { type: "phase.started", phase });
  const started = performance.now();
  return new Promise((resolveRun, reject) => {
    const env: NodeJS.ProcessEnv = {};
    for (const key of [
      "PATH",
      "HOME",
      "USERPROFILE",
      "USER",
      "LOGNAME",
      "SystemRoot",
      "SYSTEMROOT",
      "WINDIR",
      "TEMP",
      "TMP",
      "TMPDIR",
      "LANG",
      "LC_ALL",
    ])
      if (process.env[key]) env[key] = process.env[key];
    Object.assign(env, {
      CI: "1",
      NO_COLOR: "1",
      EXPO_NO_TELEMETRY: "1",
      NEXT_TELEMETRY_DISABLED: "1",
      ...options.env,
    });
    const child = spawn(process.execPath, args, {
      cwd,
      env,
      shell: false,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const decoder = new StringDecoder("utf8");
    let output = "";
    let reason: "cancelled" | "timeout" | undefined;
    let escalation: NodeJS.Timeout | undefined;
    let abandon: NodeJS.Timeout | undefined;
    let settled = false;
    const kill = (signal: NodeJS.Signals) => {
      try {
        if (process.platform !== "win32" && child.pid)
          process.kill(-child.pid, signal);
        else if (
          signal === "SIGKILL" &&
          child.pid &&
          (process.env.SystemRoot ?? process.env.SYSTEMROOT)
        ) {
          const killer = spawn(
            join(
              process.env.SystemRoot ?? process.env.SYSTEMROOT!,
              "System32",
              "taskkill.exe",
            ),
            ["/PID", String(child.pid), "/T", "/F"],
            { shell: false, stdio: "ignore" },
          );
          killer.on("error", () => child.kill(signal));
        } else child.kill(signal);
      } catch {
        /* A terminated process group needs no further action. */
      }
    };
    const finish = (code: number | null, uncertain: boolean) => {
      if (settled) return;
      settled = true;
      cleanup();
      output += decoder.end();
      const result: PhaseResult = {
        phase,
        argv: args.map((a) => sanitizeLog(a, options.secrets)),
        status: reason ?? (code === 0 ? "passed" : "failed"),
        durationMs: Math.round(performance.now() - started),
        exitCode: code,
        output: sanitizeLog(output, options.secrets),
        ...(uncertain ? { shutdown: "uncertain" as const } : {}),
      };
      isolate(options.onPhase, result);
      isolate(options.onEvent, { type: "phase.finished", phase, result });
      // The gate owner records its own failures; none changes the outcome.
      void Promise.resolve(options.gates?.afterPhase?.(result))
        .catch(() => undefined)
        .then(() => resolveRun(result));
    };
    const hardKill = () => {
      kill("SIGKILL");
      // Closure is awaited; if it is never observed, say so instead of hanging.
      abandon ??= setTimeout(() => finish(null, true), 5000);
    };
    const stop = (value: "cancelled" | "timeout") => {
      if (reason) return;
      reason = value;
      kill("SIGTERM");
      escalation = setTimeout(hardKill, 1500);
    };
    const interrupt = () => stop("cancelled");
    const force = () => {
      if (!reason) reason = "cancelled";
      clearTimeout(escalation);
      hardKill();
    };
    options.signal?.addEventListener("abort", interrupt, { once: true });
    options.forceSignal?.addEventListener("abort", force, { once: true });
    if (options.signal?.aborted) interrupt();
    if (options.forceSignal?.aborted) force();
    const timer = setTimeout(
      () => stop("timeout"),
      options.timeoutMs ?? 120_000,
    );
    const collect = (stream: "stdout" | "stderr") => (chunk: Buffer) => {
      output = (output + decoder.write(chunk)).slice(-64 * 1024);
      isolate(options.onEvent, { type: "phase.output", phase, stream, chunk });
    };
    child.stdout.on("data", collect("stdout"));
    child.stderr.on("data", collect("stderr"));
    const cleanup = () => {
      clearTimeout(timer);
      clearTimeout(escalation);
      clearTimeout(abandon);
      options.signal?.removeEventListener("abort", interrupt);
      options.forceSignal?.removeEventListener("abort", force);
    };
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(
        new ProjectError(
          "PROCESS_FAILED",
          `Cannot start ${phase}: ${sanitizeLog(error.message, options.secrets)}.`,
          1,
        ),
      );
    });
    child.once("close", (code) => finish(code, false));
  });
}
export function requirePhase(result: PhaseResult, location?: string): void {
  if (result.status === "passed") return;
  throw new ProjectError(
    result.status === "cancelled" ? "CANCELLED" : "SETUP_PHASE_FAILED",
    `${result.phase} ${result.status} (exit ${result.exitCode ?? "none"}).${location ? ` Files were preserved at ${location}.` : ""}`,
    result.status === "cancelled" ? 130 : 1,
    { phase: result.phase, output: result.output },
  );
}
export interface NpmIdentity {
  path: string;
  version: string;
}
/**
 * Locate and validate the npm CLI now. Nothing is memoized: a long-lived
 * process (the workbench) must not treat a stale answer as execution
 * authority, so each operation reads its own identity and passes it along.
 */
export async function npmIdentity(): Promise<NpmIdentity> {
  const candidates = [
    process.env.npm_execpath,
    ...String(process.env.PATH ?? "")
      .split(delimiter)
      .map((path) =>
        join(path, process.platform === "win32" ? "npm.cmd" : "npm"),
      ),
  ].filter((s): s is string => Boolean(s));
  for (const candidate of candidates) {
    try {
      let path = await realpath(candidate);
      if (path.endsWith("npm.cmd"))
        path = join(dirname(path), "node_modules/npm/bin/npm-cli.js");
      if (
        !path.endsWith("/bin/npm-cli.js") &&
        !path.endsWith("\\bin\\npm-cli.js")
      )
        continue;
      const pkg = (await readJson(
        join(dirname(dirname(path)), "package.json"),
      )) as { name?: string; version?: string };
      if (
        pkg.name !== "npm" ||
        !pkg.version ||
        !/^\d+\.\d+\.\d+$/.test(pkg.version)
      )
        continue;
      return { path, version: pkg.version };
    } catch {
      /* Try another installed npm CLI. */
    }
  }
  throw new ProjectError(
    "NPM_UNAVAILABLE",
    "A working npm installation with npm-cli.js is required.",
    1,
  );
}
export interface NpmFingerprint extends NpmIdentity {
  /** SHA-256 of the npm CLI entrypoint bytes, so a replaced file is noticed. */
  entrypointSha256: string;
}
/** A checked identity for one operation: path, version and the entrypoint's digest. */
export async function fingerprintNpm(
  npm: NpmIdentity,
): Promise<NpmFingerprint> {
  const stat = await lstat(npm.path).catch(() => undefined);
  if (!stat?.isFile() || stat.size > 4 * 1024 * 1024)
    throw new ProjectError(
      "NPM_UNAVAILABLE",
      "The npm CLI entrypoint cannot be fingerprinted.",
      1,
    );
  return {
    ...npm,
    entrypointSha256: createHash("sha256")
      .update(await readFile(npm.path))
      .digest("hex"),
  };
}
export function runtimeOf(npm: NpmIdentity): Runtime {
  return {
    node: process.versions.node,
    npm: npm.version,
    platform: process.platform,
    arch: process.arch,
  };
}
/** One freshly validated npm identity and the runtime record derived from it. */
export async function runtimeIdentity(): Promise<{
  npm: NpmIdentity;
  runtime: Runtime;
}> {
  const npm = await npmIdentity();
  return { npm, runtime: runtimeOf(npm) };
}
export async function currentRuntime(npm?: NpmIdentity): Promise<Runtime> {
  return runtimeOf(npm ?? (await npmIdentity()));
}
export async function npmCommand(
  phase: string,
  args: string[],
  cwd: string,
  options: RunnerOptions = {},
): Promise<PhaseResult> {
  const root = await ensureCache(options.cache);
  const configuration = await mkdtemp(join(root, "npm-config-"));
  await options.gates?.resource?.("npm-config", configuration);
  await writeFile(
    join(configuration, "user.npmrc"),
    "registry=https://registry.npmjs.org/\naudit=false\nfund=false\n",
    { flag: "wx", mode: 0o600 },
  );
  await writeFile(join(configuration, "global.npmrc"), "", {
    flag: "wx",
    mode: 0o600,
  });
  return runNode(
    phase,
    [
      (options.npm ?? (await npmIdentity())).path,
      ...args,
      "--no-audit",
      "--no-fund",
      ...(options.offline ? ["--offline"] : []),
      "--cache",
      resolve(options.npmCache ?? join(root, "npm")),
      "--userconfig",
      join(configuration, "user.npmrc"),
      "--globalconfig",
      join(configuration, "global.npmrc"),
    ],
    cwd,
    options,
  );
}
export async function installCreator(
  creator: Creator,
  options: RunnerOptions = {},
): Promise<{ root: string; entrypoint: string }> {
  const adapter = adapterFor(creator.adapter);
  if (
    !adapter.creator ||
    adapter.creator.package !== creator.package ||
    adapter.creator.entrypoint !== creator.entrypoint ||
    !satisfies(creator.version, adapter.creator.range)
  )
    throw new ProjectError(
      "UNSUPPORTED_CREATOR",
      "Creator identity or version is outside the reviewed adapter registry.",
    );
  if (
    creator.engines.node &&
    !satisfies(process.versions.node, creator.engines.node)
  )
    throw new ProjectError(
      "NODE_INCOMPATIBLE",
      `Creator requires Node ${creator.engines.node}.`,
    );
  const root = await mkdtemp(
    join(await ensureCache(options.cache), "creator-"),
  );
  await options.gates?.resource?.("creator-context", root);
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({
      name: "project-maker-creator-context",
      version: "1.0.0",
      private: true,
      dependencies: { [creator.package]: creator.version },
    }),
    { flag: "wx", mode: 0o600 },
  );
  requirePhase(
    await npmCommand(
      "creator-install",
      ["install", "--ignore-scripts"],
      root,
      options,
    ),
    root,
  );
  const lock = (await readJson(
    join(root, "package-lock.json"),
    16 * 1024 * 1024,
  )) as { packages?: Record<string, { version?: string; integrity?: string }> };
  const locked = lock.packages?.[`node_modules/${creator.package}`];
  if (
    locked?.version !== creator.version ||
    locked.integrity !== creator.integrity
  )
    throw new ProjectError(
      "CREATOR_INTEGRITY",
      `Installed creator does not match its frozen version and integrity. Inspect ${root}.`,
      1,
    );
  const directory = join(root, "node_modules", creator.package);
  const pkg = (await readJson(join(directory, "package.json"))) as {
    name?: string;
    version?: string;
  };
  const entrypoint = join(directory, creator.entrypoint);
  const stat = await lstat(entrypoint);
  if (
    pkg.name !== creator.package ||
    pkg.version !== creator.version ||
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    !(await readFile(entrypoint)).length
  )
    throw new ProjectError(
      "CREATOR_IDENTITY",
      `Invalid installed creator entrypoint. Inspect ${root}.`,
      1,
    );
  return { root, entrypoint };
}
