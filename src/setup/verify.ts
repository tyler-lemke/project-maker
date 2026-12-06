import { lstat, mkdtemp, open, readFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectError } from "../domain/errors.js";
import type { Profile } from "../domain/profile.js";
import { planRecommendation, planScope } from "./planner.js";
import {
  captureArtifact,
  loadArtifact,
  publishArtifact,
  storeArtifact,
} from "./artifacts.js";
import { ensureCache, writeRecord } from "./cache.js";
import type { Sources } from "./compose.js";
import {
  evidenceSchema,
  type SetupEvidence,
  type SourceArtifact,
} from "./contracts.js";
import { byteDigest } from "./filesystem.js";
import { SETUP_SUITE } from "./registry.js";
import {
  currentRuntime,
  npmCommand,
  requirePhase,
  runNode,
  type PhaseResult,
  type RunnerOptions,
} from "./runner.js";

export interface StageLimit {
  stage: "browser" | "postgres" | "native";
  /** unavailable: the project needs it and nothing here runs it. omitted: not applicable. */
  status: "unavailable" | "omitted";
  detail: string;
}
/**
 * Stages this tool never runs on its own. They are reported as unavailable
 * (needed) or omitted (not applicable) and never as passed. Shared by the
 * verifier and by the pre-generation outlook so both say the same thing.
 */
export function unobservedStages(project: {
  app: Profile["app"];
  storage: string;
}): StageLimit[] {
  return [
    {
      stage: "browser",
      status: ["web", "static", "mobile", "extension"].includes(project.app)
        ? "unavailable"
        : "omitted",
      detail: "Browser execution is a separate opt-in environment check",
    },
    {
      stage: "postgres",
      status: project.storage === "postgres" ? "unavailable" : "omitted",
      detail: "Live PostgreSQL service required",
    },
    {
      stage: "native",
      status: ["mobile", "desktop"].includes(project.app)
        ? "unavailable"
        : "omitted",
      detail: "Native emulator/device tooling required",
    },
  ];
}
export async function captureInstalled(
  artifact: SourceArtifact,
  files: Sources,
  target: string,
  options: RunnerOptions = {},
): Promise<SourceArtifact> {
  for (const item of artifact.files) {
    const stat = await lstat(join(target, item.path));
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.nlink !== 1 ||
      stat.size !== item.bytes ||
      byteDigest(await readFile(join(target, item.path))) !== item.sha256
    )
      throw new ProjectError(
        "SOURCE_CHANGED",
        `Source changed during installation: ${item.path}. Original source artifact remains available; inspect ${target}.`,
        1,
      );
  }
  const path = join(target, "package-lock.json");
  const stat = await lstat(path);
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.nlink !== 1 ||
    stat.size > 16 * 1024 * 1024
  )
    throw new ProjectError(
      "INVALID_LOCK",
      "Dependency lock must be a bounded regular file.",
      1,
    );
  const handle = await open(path, "r");
  let lock: Buffer;
  try {
    lock = await handle.readFile();
  } finally {
    await handle.close();
  }
  let data: {
    lockfileVersion?: number;
    packages?: Record<
      string,
      {
        version?: string;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      }
    >;
  };
  try {
    data = JSON.parse(lock.toString("utf8")) as typeof data;
  } catch {
    throw new ProjectError("INVALID_LOCK", "Dependency lock is malformed.", 1);
  }
  if (data.lockfileVersion !== 3 || !data.packages?.[""])
    throw new ProjectError(
      "INVALID_LOCK",
      "npm lockfileVersion 3 is required.",
      1,
    );
  const pkg = JSON.parse(files.get("package.json")!.data.toString("utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  for (const [name, version] of Object.entries({
    ...pkg.dependencies,
    ...pkg.devDependencies,
  })) {
    if (
      /^\d+\.\d+\.\d+$/.test(version) &&
      data.packages[`node_modules/${name}`]?.version !== version
    )
      throw new ProjectError(
        "LOCK_PIN_MISMATCH",
        `Lock does not retain ${name}@${version}.`,
        1,
      );
  }
  const source = new Map(files);
  source.set("package-lock.json", { data: lock, executable: false });
  const captured = captureArtifact(artifact.plan, source);
  await storeArtifact(captured, source, options.cache);
  await writeRecord(join(target, "project-maker.state.json"), {
    schemaVersion: 1,
    kind: "project-state",
    sourceArtifact: artifact.id,
    installedArtifact: captured.id,
    lockDigest: captured.lockDigest,
    installedAt: new Date().toISOString(),
    runtime: await currentRuntime(),
  });
  return captured;
}
export async function verifyProject(
  artifact: SourceArtifact,
  target: string,
  options: RunnerOptions = {},
  phases: PhaseResult[] = [],
): Promise<SetupEvidence> {
  const plan = artifact.plan;
  const rec = planRecommendation(plan);
  const evidence: SetupEvidence = {
    schemaVersion: 1,
    kind: "setup-evidence",
    planId: plan.id,
    snapshotId: plan.snapshot.id,
    artifactId: artifact.id,
    ...(artifact.lockDigest ? { lockDigest: artifact.lockDigest } : {}),
    suite: SETUP_SUITE,
    runtime: await currentRuntime(),
    checkedAt: new Date().toISOString(),
    scope: planScope(plan),
    results: [],
  };
  for (const stage of ["source", "install"] as const)
    evidence.results.push({
      stage,
      status: stage === "source" || artifact.lockDigest ? "passed" : "omitted",
      detail:
        stage === "source"
          ? "Materialized source hashes captured"
          : artifact.lockDigest
            ? "Dependency installation completed; lock captured"
            : "Installation was not requested",
      durationMs: 0,
      exitCode: stage === "source" || artifact.lockDigest ? 0 : null,
    });
  const creator = phases.find((p) => p.phase === "creator");
  evidence.results.push({
    stage: "creator",
    status:
      plan.adapter === "builtin"
        ? "omitted"
        : creator?.status === "passed"
          ? "passed"
          : "unavailable",
    detail:
      plan.adapter === "builtin"
        ? "Built-in source renderer selected"
        : creator
          ? `Observed exact creator ${creator.status}`
          : "No observed creator run was supplied",
    durationMs: creator?.durationMs ?? 0,
    exitCode: creator?.exitCode ?? null,
  });
  if (!artifact.lockDigest) return evidenceSchema.parse(evidence);
  if (plan.adapter === "expo") {
    const compatibility = await runNode(
      "expo-compatibility",
      ["node_modules/expo/bin/cli", "install", "--check"],
      target,
      { ...options, env: { EXPO_OFFLINE: options.offline ? "1" : "0" } },
    );
    if (compatibility.status !== "passed") {
      evidence.results.push({
        stage: "compatibility",
        status: "failed",
        detail: compatibility.output.slice(-4000),
        durationMs: compatibility.durationMs,
        exitCode: compatibility.exitCode,
      });
      return evidenceSchema.parse(evidence);
    }
  }
  for (const [stage, args] of [
    ["compatibility", ["ls", "--all", "--json"]],
    ["checks", ["run", "check"]],
    ["build", ["run", "build"]],
  ] as const) {
    const result = await npmCommand(stage, [...args], target, {
      ...options,
      timeoutMs: stage === "build" ? 300_000 : 120_000,
    });
    evidence.results.push({
      stage,
      status: result.status === "passed" ? "passed" : "failed",
      detail:
        result.status === "passed"
          ? `${stage} completed`
          : result.output.slice(-4000),
      durationMs: result.durationMs,
      exitCode: result.exitCode,
    });
    if (result.status !== "passed") return evidenceSchema.parse(evidence);
  }
  const auth = plan.features?.includes("auth");
  if (plan.adapter === "next" || auth) {
    evidence.results.push({
      stage: "http",
      status: "unavailable",
      detail:
        "SSR/auth requires its browser or live PostgreSQL integration environment; SQLite is not a substitute",
      durationMs: 0,
      exitCode: null,
    });
  } else if (
    plan.profile.app === "api" ||
    plan.profile.app === "web" ||
    plan.features?.includes("backend")
  ) {
    const prefix = plan.features?.includes("backend") ? "backend/" : "";
    const appPath =
      rec.topology === "microservices"
        ? "services/tasks/app.js"
        : "server/app.js";
    const repository =
      rec.topology === "modular"
        ? "server/modules/tasks/repository.js"
        : rec.topology === "microservices"
          ? "services/tasks/repository.js"
          : "server/repository.js";
    const appSource = await readFile(
      join(target, prefix, "dist", appPath),
      "utf8",
    );
    const repositorySource = await readFile(
      join(target, prefix, "dist", repository),
      "utf8",
    );
    // The real factories are exercised through Fastify's HTTP injection, which needs no TCP permission.
    const result = await runNode(
      "http",
      [
        "--input-type=module",
        "-e",
        runtimeProbe(appPath, repository, appSource, repositorySource),
      ],
      join(target, prefix),
      { ...options, timeoutMs: 30_000 },
    );
    evidence.results.push({
      stage: "http",
      status: result.status === "passed" ? "passed" : "failed",
      detail:
        result.status === "passed"
          ? "Compiled HTTP create/list/complete/delete validation passed"
          : result.output.slice(-4000),
      durationMs: result.durationMs,
      exitCode: result.exitCode,
    });
  }
  if (plan.profile.app === "cli") {
    const result = await runNode(
      "cli-runtime",
      [
        "--input-type=module",
        "-e",
        `import {spawnSync} from "node:child_process"; import assert from "node:assert/strict"; import {mkdtemp} from "node:fs/promises"; import {tmpdir} from "node:os"; import {join} from "node:path"; const dir=await mkdtemp(join(tmpdir(),"pm-cli-probe-")); const run=(args)=>spawnSync(process.execPath,["dist/src/main.js",...args,"--data-file",join(dir,"tasks.json"),"--json"],{encoding:"utf8",timeout:10000}); let r=run(["add","Probe task"]); assert.equal(r.status,0,r.stderr); const created=JSON.parse(r.stdout); r=run(["list"]); assert.equal(r.status,0); const tasks=JSON.parse(r.stdout); assert.equal(tasks.length,1); r=run(["done",tasks[0].id]); assert.equal(r.status,0,r.stderr); assert.equal(JSON.parse(run(["list"]).stdout)[0].completed,true); r=run(["remove",tasks[0].id]); assert.equal(r.status,0); assert.notEqual(run(["done",tasks[0].id]).status,0);`,
      ],
      target,
      options,
    );
    evidence.results.push({
      stage: "http",
      status: result.status === "passed" ? "passed" : "failed",
      detail: "Compiled CLI persistence/missing-ID probe: " + result.status,
      durationMs: result.durationMs,
      exitCode: result.exitCode,
    });
  }
  const replayRoot = await mkdtemp(
    join(await ensureCache(options.cache), "replay-probe-"),
  );
  try {
    const captured = await loadArtifact(artifact.id, options.cache);
    const replayed = await publishArtifact(captured.artifact, captured.files, {
      name: "replayed",
      output: replayRoot,
    });
    for (const item of artifact.files)
      if (byteDigest(await readFile(join(replayed, item.path))) !== item.sha256)
        throw new Error("Replay hash mismatch");
    evidence.results.push({
      stage: "replay",
      status: "passed",
      detail:
        "Cached source and dependency lock replayed with byte-identical hashes",
      durationMs: 0,
      exitCode: 0,
    });
  } catch {
    evidence.results.push({
      stage: "replay",
      status: "failed",
      detail: `Replay failed; inspect ${replayRoot}`,
      durationMs: 0,
      exitCode: 1,
    });
  }
  const packaged = await npmCommand(
    "package",
    ["pack", "--ignore-scripts", "--pack-destination", replayRoot, "--json"],
    target,
    options,
  );
  evidence.results.push({
    stage: "package",
    status: packaged.status === "passed" ? "passed" : "failed",
    detail:
      packaged.status === "passed"
        ? "Generated project packs successfully"
        : packaged.output.slice(-4000),
    durationMs: packaged.durationMs,
    exitCode: packaged.exitCode,
  });
  if (
    rec.storage === "postgres" &&
    options.verificationEnv?.DATABASE_URL &&
    plan.features?.some((f) => f !== "backend")
  ) {
    const prefix = plan.features.includes("backend") ? "backend/" : "";
    const reportPath = join(replayRoot, "postgres-tests.json");
    const result = await npmCommand(
      "postgres",
      [
        "run",
        ...(prefix ? ["--workspace", "backend"] : []),
        "test",
        "--",
        "-t",
        "real",
        "--reporter=json",
        "--outputFile",
        reportPath,
      ],
      target,
      { ...options, env: options.verificationEnv, timeoutMs: 120000 },
    );
    let passed = false;
    try {
      const report = JSON.parse(await readFile(reportPath, "utf8")) as {
        numPassedTests?: number;
        testResults?: {
          assertionResults?: { status: string; fullName: string }[];
        }[];
      };
      const outcomes =
        report.testResults?.flatMap((t) => t.assertionResults ?? []) ?? [];
      const required = [
        ...(plan.features.includes("auth") ? ["real auth"] : []),
        ...(plan.features.includes("jobs") ? ["real durable jobs"] : []),
        ...(plan.features.includes("uploads") ? ["real upload ownership"] : []),
      ];
      passed =
        result.status === "passed" &&
        required.every((name) =>
          outcomes.some(
            (t) => t.status === "passed" && t.fullName.includes(name),
          ),
        ) &&
        (report.numPassedTests ?? 0) > 0;
    } catch {
      /* Missing or malformed runtime evidence is a failure. */
    }
    evidence.results.push({
      stage: "postgres",
      status: passed ? "passed" : "failed",
      detail: passed
        ? "Real selected PostgreSQL feature tests executed against the explicit disposable service"
        : result.output.slice(-4000),
      durationMs: result.durationMs,
      exitCode: passed ? 0 : (result.exitCode ?? 1),
    });
    if (passed && auth) {
      const http = evidence.results.find((r) => r.stage === "http")!;
      http.status = "passed";
      http.detail =
        "Real auth/task HTTP integration tests executed against PostgreSQL";
      http.exitCode = 0;
    }
  }
  for (const limit of unobservedStages({
    app: plan.profile.app,
    storage: rec.storage,
  }))
    if (!evidence.results.some((r) => r.stage === limit.stage))
      evidence.results.push({
        stage: limit.stage,
        status: limit.status,
        detail: limit.detail,
        durationMs: 0,
        exitCode: null,
      });
  return evidenceSchema.parse(evidence);
}
function runtimeProbe(
  appPath: string,
  repository: string,
  appSource: string,
  repositorySource: string,
): string {
  // Reviewed factories retain these exported contracts across supported topologies.
  const factory = appPath.startsWith("services/")
    ? "createTasksApp"
    : "createApp";
  if (
    !appSource.includes(factory) ||
    !repositorySource.includes("createRepository")
  )
    return 'throw new Error("Unsupported factory contract; update the probe");';
  return `import assert from "node:assert/strict"; import {mkdtemp} from "node:fs/promises"; import {tmpdir} from "node:os"; import {join} from "node:path"; import {${factory}} from "./dist/${appPath}"; import {createRepository} from "./dist/${repository}";
const dir=await mkdtemp(join(tmpdir(),"pm-http-")); const repo=await createRepository(join(dir,"tasks.db")); let app=await ${factory}(repo);
try {let response=await app.inject({method:"POST",url:"/api/tasks",payload:{title:"Probe task"}}); assert.equal(response.statusCode,201); const task=response.json(); assert.equal(task.title,"Probe task"); response=await app.inject({method:"PATCH",url:"/api/tasks/"+task.id,payload:{completed:true}}); assert.equal(response.statusCode,200); assert.equal(response.json().completed,true); await app.close(); app=await ${factory}(await createRepository(join(dir,"tasks.db"))); response=await app.inject({method:"GET",url:"/api/tasks"}); assert.equal(response.statusCode,200); assert(response.json().some(t=>t.id===task.id && t.completed)); response=await app.inject({method:"DELETE",url:"/api/tasks/"+task.id}); assert.equal(response.statusCode,204); response=await app.inject({method:"DELETE",url:"/api/tasks/"+task.id}); assert.equal(response.statusCode,404);} finally {await app.close();}`;
}
export async function installProject(
  artifact: SourceArtifact,
  files: Sources,
  target: string,
  options: RunnerOptions = {},
  /** Install exactly the captured lock (`npm ci`) instead of resolving anew. */
  fromLock = false,
): Promise<SourceArtifact> {
  requirePhase(
    await npmCommand(
      "install",
      [fromLock ? "ci" : "install", "--engine-strict"],
      target,
      options,
    ),
    target,
  );
  return captureInstalled(artifact, files, target, options);
}
