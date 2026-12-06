import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A disposable npm CLI: a real Node script run by the real runner as a real
 * child process. Its behavior per subcommand comes from behavior.json next to
 * it, so tests can script output bursts, split bytes, hangs and failures
 * without network access. It never touches the network.
 */
export interface Behavior {
  /** Per-subcommand overrides. */
  install?: SubBehavior;
  ls?: SubBehavior;
  run?: Record<string, SubBehavior>;
  pack?: SubBehavior;
  /** Default for anything unlisted. */
  default?: SubBehavior;
}
export interface SubBehavior {
  exit?: number;
  /** Text written in awkward chunks: [text, delayMs] pairs. */
  writes?: [string, number][];
  /** Bytes of repeated noise to print before finishing. */
  burstBytes?: number;
  /** Bytes in a single logical line of noise (no newline until the end). */
  longLineBytes?: number;
  /** Spawn a grandchild that records its pid here, then wait for a signal. */
  hang?: { pidFile: string };
  /** Create the lock like a successful install (default for install). */
  lock?: boolean;
}
const SCRIPT = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const behavior = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "behavior.json"), "utf8"));
const argv = process.argv.slice(2);
const sub = argv[0];
const run = sub === "run" ? (behavior.run || {})[argv[1]] : undefined;
const b = run || behavior[sub] || behavior.default || {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Every invocation is recorded so a test can prove none happened.
fs.appendFileSync(path.join(__dirname, "..", "calls.log"), JSON.stringify(argv) + "\n");
(async () => {
  for (const [text, delay] of b.writes || []) { process.stdout.write(Buffer.from(text, "latin1")); if (delay) await sleep(delay); }
  if (b.burstBytes) { const line = "noise ".repeat(40) + "\n"; let n = 0; while (n < b.burstBytes) { process.stdout.write(line); n += line.length; } }
  if (b.longLineBytes) process.stdout.write("L".repeat(b.longLineBytes) + "\n");
  if (b.hang) {
    const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
    fs.writeFileSync(b.hang.pidFile, JSON.stringify({ child: child.pid, parent: process.pid }));
    await new Promise(() => {});
  }
  if (sub === "install" && b.lock !== false && !(b.exit)) {
    const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
    const packages = { "": { name: pkg.name, version: pkg.version } };
    for (const deps of [pkg.dependencies, pkg.devDependencies]) for (const [n, v] of Object.entries(deps || {})) packages["node_modules/" + n] = { version: v.replace(/^[^0-9]*/, "") };
    fs.writeFileSync("package-lock.json", JSON.stringify({ name: pkg.name, version: pkg.version, lockfileVersion: 3, requires: true, packages }, null, 2));
  }
  await new Promise((r) => process.stdout.write("", r));
  process.exit(b.exit || 0);
})();
`;
export async function fakeNpm(
  behavior: Behavior = {},
  version = "99.1.0",
): Promise<{
  root: string;
  execpath: string;
  set: (b: Behavior) => Promise<void>;
}> {
  const root = await mkdtemp(join(tmpdir(), "pm-fake-npm-"));
  await mkdir(join(root, "bin"));
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ name: "npm", version }),
  );
  const execpath = join(root, "bin", "npm-cli.js");
  await writeFile(execpath, SCRIPT);
  await chmod(execpath, 0o755);
  const set = (b: Behavior) =>
    writeFile(join(root, "behavior.json"), JSON.stringify(b));
  await set(behavior);
  return { root, execpath, set };
}
