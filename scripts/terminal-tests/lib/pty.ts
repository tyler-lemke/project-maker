import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface PtyExit {
  code: number | null;
  signal: string | null;
}
export interface PtyModes {
  icanon?: boolean;
  echo?: boolean;
  isig?: boolean;
  error?: string;
}
export interface Pty {
  readonly backend: string;
  readonly pid: number;
  write(data: string): void;
  resize(columns: number, rows: number): void;
  /** Signal the child process only (never its descendants). */
  signal(name: "SIGINT" | "SIGTERM" | "SIGKILL"): void;
  /** The terminal's input modes, when the backend can read them. */
  modes(): Promise<PtyModes>;
  onData(listener: (data: string) => void): void;
  readonly exited: Promise<PtyExit>;
  dispose(): void;
}
export interface PtyOptions {
  file: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  columns: number;
  rows: number;
}
export class PtyUnavailable extends Error {}

const here = dirname(fileURLToPath(import.meta.url));
export const workspace = resolve(here, "..");

interface NodePtyModule {
  spawn(
    file: string,
    args: string[],
    options: {
      name: string;
      cols: number;
      rows: number;
      cwd: string;
      env: Record<string, string>;
    },
  ): {
    pid: number;
    write(data: string): void;
    resize(cols: number, rows: number): void;
    kill(signal?: string): void;
    onData(listener: (data: string) => void): void;
    onExit(
      listener: (event: { exitCode: number; signal?: number }) => void,
    ): void;
  };
}

/** The pinned, separately installed node-pty, if it can be loaded. */
export function loadNodePty(): { module: NodePtyModule; version: string } {
  const require = createRequire(join(workspace, "package.json"));
  try {
    const module = require("node-pty") as NodePtyModule;
    const version = (require("node-pty/package.json") as { version: string })
      .version;
    return { module, version };
  } catch (error) {
    throw new PtyUnavailable(
      `node-pty is not installed or its native addon did not load: ${(error as Error).message.split("\n")[0]}`,
    );
  }
}

function nodePtyBackend(
  options: PtyOptions,
  backend: ReturnType<typeof loadNodePty>,
): Pty {
  const child = backend.module.spawn(options.file, options.args, {
    name: "xterm-256color",
    cols: options.columns,
    rows: options.rows,
    cwd: options.cwd,
    env: options.env,
  });
  const listeners: ((data: string) => void)[] = [];
  child.onData((data) => listeners.forEach((l) => l(data)));
  const exited = new Promise<PtyExit>((done) =>
    child.onExit((event) =>
      done({
        code: event.signal ? null : event.exitCode,
        signal: event.signal ? `signal ${event.signal}` : null,
      }),
    ),
  );
  return {
    backend: `node-pty ${backend.version}`,
    pid: child.pid,
    write: (data) => child.write(data),
    resize: (columns, rows) => child.resize(columns, rows),
    signal: (name) => child.kill(name),
    // node-pty does not expose termios; callers use a shell wrapper instead.
    modes: async () => ({ error: "unavailable with node-pty" }),
    onData: (listener) => listeners.push(listener),
    exited,
    dispose: () => {
      try {
        child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    },
  };
}

function pythonBackend(options: PtyOptions): Promise<Pty> {
  return new Promise((resolveStart, reject) => {
    const bridge = spawn(
      "python3",
      [
        join(workspace, "pty-bridge.py"),
        String(options.columns),
        String(options.rows),
        options.cwd,
        "--",
        options.file,
        ...options.args,
      ],
      { env: options.env, stdio: ["pipe", "pipe", "pipe"] },
    );
    let stderr = "";
    bridge.stderr.on("data", (d) => (stderr += d));
    const listeners: ((data: string) => void)[] = [];
    const waiting: ((modes: PtyModes) => void)[] = [];
    let pid = 0;
    let finalModes: PtyModes | undefined;
    let exitInfo: ((exit: PtyExit) => void) | undefined;
    const exited = new Promise<PtyExit>((done) => (exitInfo = done));
    let started = false;
    let buffer = "";
    const decoder = new TextDecoder("utf-8");
    bridge.on("error", (error) =>
      reject(new PtyUnavailable(`python3 is not available: ${error.message}`)),
    );
    bridge.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let at: number;
      while ((at = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        if (!line) continue;
        const message = JSON.parse(line) as Record<string, unknown>;
        if (message.t === "pid") {
          pid = Number(message.pid);
          started = true;
          resolveStart(api);
        } else if (message.t === "d") {
          const text = decoder.decode(
            Buffer.from(String(message.d), "base64"),
            { stream: true },
          );
          listeners.forEach((l) => l(text));
        } else if (message.t === "m") {
          if (message.final) finalModes = message as PtyModes;
          else waiting.shift()?.(message as PtyModes);
        } else if (message.t === "x")
          exitInfo?.({
            code: (message.code as number | null) ?? null,
            signal: (message.sig as string | null) ?? null,
          });
      }
    });
    bridge.on("close", () => {
      if (!started)
        reject(
          new PtyUnavailable(`PTY bridge failed to start: ${stderr.trim()}`),
        );
      exitInfo?.({ code: null, signal: "bridge closed" });
    });
    const send = (message: object) => {
      if (bridge.stdin.writable)
        bridge.stdin.write(JSON.stringify(message) + "\n");
    };
    const api: Pty = {
      backend: "posix-pty (python3 stdlib bridge)",
      get pid() {
        return pid;
      },
      write: (data) =>
        send({ t: "w", d: Buffer.from(data, "utf8").toString("base64") }),
      resize: (columns, rows) => send({ t: "r", cols: columns, rows }),
      signal: (name) => send({ t: "s", sig: name }),
      modes: () =>
        finalModes
          ? Promise.resolve(finalModes)
          : new Promise<PtyModes>((done) => {
              waiting.push(done);
              send({ t: "q" });
              setTimeout(() => done({ error: "no reply" }), 2000).unref();
            }),
      onData: (listener) => listeners.push(listener),
      exited,
      dispose: () => {
        bridge.kill("SIGKILL");
      },
    };
  });
}

/** Prefer the pinned node-pty; otherwise the standard-library bridge (POSIX only). */
export async function spawnPty(
  options: PtyOptions,
  prefer: "node-pty" | "posix-pty" | "auto" = "auto",
): Promise<Pty> {
  if (prefer !== "posix-pty") {
    try {
      return nodePtyBackend(options, loadNodePty());
    } catch (error) {
      if (prefer === "node-pty") throw error;
    }
  }
  if (process.platform === "win32")
    throw new PtyUnavailable(
      "No PTY backend is available on Windows without node-pty.",
    );
  return pythonBackend(options);
}
