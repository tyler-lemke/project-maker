import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { satisfies } from "semver";
import { ProjectError } from "../domain/errors.js";
import type { SetupPlan } from "./contracts.js";
import { npmIdentity, sanitizeLog } from "./runner.js";
import { planRecommendation } from "./planner.js";
const execute = promisify(execFile);
export interface DoctorCheck {
  name: string;
  required: boolean;
  status: "ready" | "missing" | "incompatible" | "unavailable";
  detail: string;
  repair: string;
}
export interface ReadonlyProbe {
  code: number | null;
  output: string;
}
export async function toolProbe(
  tool: string,
  args: string[],
  signal?: AbortSignal,
): Promise<ReadonlyProbe> {
  try {
    const result = await execute(tool, args, {
      ...(signal ? { signal } : {}),
      timeout: 3000,
      maxBuffer: 64 * 1024,
      encoding: "utf8",
      windowsHide: true,
    });
    return {
      code: 0,
      output: sanitizeLog(result.stdout + result.stderr).slice(0, 1000),
    };
  } catch (error) {
    const result = error as { code?: number; stdout?: string; stderr?: string };
    return {
      code: typeof result.code === "number" ? result.code : null,
      output: sanitizeLog((result.stdout ?? "") + (result.stderr ?? "")).slice(
        0,
        1000,
      ),
    };
  }
}
export async function diagnose(
  plan?: SetupPlan,
  options: {
    output?: string;
    probe?: typeof toolProbe;
    /** Stops waiting for read-only probes; their child processes are killed. */
    signal?: AbortSignal;
  } = {},
): Promise<{
  ready: boolean;
  checks: DoctorCheck[];
  nativeExecution: "not performed";
}> {
  const checks: DoctorCheck[] = [];
  checks.push({
    name: "Node.js",
    required: true,
    status: satisfies(process.versions.node, ">=24") ? "ready" : "incompatible",
    detail: process.version,
    repair:
      "Install Node.js 24 or newer; match the frozen runtime when comparing verification evidence.",
  });
  try {
    const npm = await npmIdentity();
    checks.push({
      name: "npm",
      required: true,
      status: "ready",
      detail: npm.version,
      repair: "Install npm with Node.js.",
    });
  } catch {
    checks.push({
      name: "npm",
      required: true,
      status: "missing",
      detail: "No supported npm CLI identity",
      repair:
        "Install npm with Node.js; make its npm-cli.js accessible through PATH.",
    });
  }
  const parent = resolve(options.output ?? ".");
  const writable = await access(parent, constants.W_OK).then(
    async () => (await stat(parent)).isDirectory(),
    () => false,
  );
  checks.push({
    name: "Output parent",
    required: true,
    status: writable ? "ready" : "unavailable",
    detail: parent,
    repair: "Select an existing writable output directory with --output.",
  });
  const creator = plan?.snapshot.creators.find(
    (c) => c.adapter === plan.adapter,
  );
  if (creator)
    checks.push({
      name: `${creator.package}@${creator.version}`,
      required: true,
      status:
        !creator.engines.node ||
        satisfies(process.versions.node, creator.engines.node)
          ? "ready"
          : "incompatible",
      detail: `Exact package will be installed in an owned context; global CLI installation is unnecessary. Node range: ${creator.engines.node ?? "adapter requires 24+"}.`,
      repair: "Use a supported runtime or resolve a new supported snapshot.",
    });
  const probe: typeof toolProbe =
    options.probe ?? ((tool, args) => toolProbe(tool, args, options.signal));
  const cancelled = () => {
    if (options.signal?.aborted)
      throw new ProjectError("CANCELLED", "Diagnosis cancelled.", 130);
  };
  cancelled();
  const server =
    plan &&
    (["web", "api"].includes(plan.profile.app) ||
      plan.features?.includes("backend"));
  const postgres =
    (server && planRecommendation(plan).storage === "postgres") ||
    plan?.features?.some((f) => ["auth", "jobs", "uploads"].includes(f));
  cancelled();
  if (postgres) {
    const installed = await probe("docker", ["compose", "version"]);
    checks.push({
      name: "Docker Compose",
      required: false,
      status: installed.code === 0 ? "ready" : "missing",
      detail: installed.output || "Compose not found",
      repair:
        "Install/start Docker for the local PostgreSQL helper, or supply an external DATABASE_URL.",
    });
    if (installed.code === 0) {
      const ready = await probe("docker", [
        "info",
        "--format",
        "{{.ServerVersion}}",
      ]);
      checks.push({
        name: "Docker daemon",
        required: false,
        status: ready.code === 0 ? "ready" : "unavailable",
        detail: ready.output || "Daemon unavailable",
        repair:
          "Start Docker before running npm run db:up; no services were started by doctor.",
      });
    }
  }
  cancelled();
  if (plan?.profile.app === "mobile") {
    const adb = await probe("adb", ["version"]);
    checks.push({
      name: "Android SDK",
      required: false,
      status: adb.code === 0 ? "ready" : "missing",
      detail: adb.output || "adb not found",
      repair:
        "Install Android SDK platform-tools for Android device/emulator testing.",
    });
    if (process.platform === "darwin") {
      const xcode = await probe("xcodebuild", ["-version"]);
      checks.push({
        name: "Xcode",
        required: false,
        status: xcode.code === 0 ? "ready" : "missing",
        detail: xcode.output || "Xcode unavailable",
        repair:
          "Install Xcode for iOS simulator/native builds; a web export is a separate check.",
      });
    } else
      checks.push({
        name: "iOS native builds",
        required: false,
        status: "unavailable",
        detail: "Xcode requires macOS",
        repair:
          "Use a macOS native build environment when iOS execution is needed.",
      });
  }
  cancelled();
  return {
    ready: checks.every((c) => !c.required || c.status === "ready"),
    checks,
    nativeExecution: "not performed",
  };
}
