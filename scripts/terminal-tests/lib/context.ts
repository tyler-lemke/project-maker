import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fakeNpm, type Behavior } from "../../../tests/fixtures/fake-npm.js";
import { Session, type SessionOptions } from "./session.js";

export class Unavailable extends Error {}
/** An assertion about observed behavior; its failure is a test failure, not "unavailable". */
export class Failure extends Error {}

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}
export interface Fake {
  execpath: string;
  root: string;
  set(behavior: Behavior): Promise<void>;
  calls(): Promise<string[][]>;
}

/** What one scenario can do: owned temp directories, an allowlisted environment, PTY sessions. */
export class Context {
  readonly repo = resolve(import.meta.dirname, "..", "..", "..");
  readonly cli = join(this.repo, "dist", "cli", "main.js");
  readonly observations: string[] = [];
  readonly sessions: Session[] = [];
  readonly transcriptActions: string[] = [];
  backend = "";
  constructor(
    readonly root: string,
    private readonly prefer: SessionOptions["prefer"],
  ) {}
  observe(text: string): void {
    this.observations.push(text);
  }
  expect(condition: unknown, message: string): void {
    if (!condition) throw new Failure(message);
  }
  async tmp(label: string): Promise<string> {
    const path = await mkdtemp(join(this.root, `${label}-`));
    return path;
  }
  async dir(parent: string, name: string): Promise<string> {
    const path = join(parent, name);
    await mkdir(path, { recursive: true });
    return path;
  }
  /** The only variables a child sees: no inherited tokens, registries or credentials. */
  env(
    home: string,
    extra: Record<string, string> = {},
  ): Record<string, string> {
    return {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: home,
      TERM: "xterm-256color",
      LANG: "en_US.UTF-8",
      ...extra,
    };
  }
  async fake(behavior: Behavior = {}): Promise<Fake> {
    const npm = await fakeNpm(behavior);
    return {
      execpath: npm.execpath,
      root: npm.root,
      set: npm.set,
      calls: async () =>
        (await readFile(join(npm.root, "calls.log"), "utf8").catch(() => ""))
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as string[]),
    };
  }
  /** The built CLI, spawned directly with an argument array on a real PTY. */
  async start(
    args: string[],
    options: {
      columns?: number;
      rows?: number;
      home: string;
      env?: Record<string, string>;
    },
  ): Promise<Session> {
    const session = await Session.start({
      file: process.execPath,
      args: [this.cli, ...args],
      cwd: this.repo,
      env: this.env(options.home, options.env),
      columns: options.columns ?? 120,
      rows: options.rows ?? 40,
      prefer: this.prefer,
    });
    this.backend = session.backend;
    this.sessions.push(session);
    return session;
  }
  /** The built CLI without a terminal: its streams are pipes. */
  cliPipe(
    args: string[],
    home: string,
    env: Record<string, string> = {},
  ): Promise<CliResult> {
    return new Promise((done) => {
      execFile(
        process.execPath,
        [this.cli, ...args],
        {
          env: this.env(home, { NO_COLOR: "1", ...env }),
          cwd: this.repo,
          timeout: 180_000,
          maxBuffer: 16 * 1024 * 1024,
        },
        (error, stdout, stderr) =>
          done({
            code: error ? ((error as { code?: number }).code ?? 1) : 0,
            stdout,
            stderr,
          }),
      );
    });
  }
  /** The cursor is shown and the terminal is back in line mode with echo and signals. */
  async expectRestored(session: Session): Promise<void> {
    this.expect(session.screen.cursorVisible, "The cursor was left hidden.");
    const modes = await session.modes();
    if (modes.error)
      this.observe(`terminal modes not readable (${modes.error})`);
    else {
      this.expect(
        modes.icanon && modes.echo && modes.isig,
        `Raw mode was left on: ${JSON.stringify(modes)}`,
      );
      this.observe("terminal modes restored (canonical, echo, signals on)");
    }
  }
  alive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EPERM";
    }
  }
  async untilGone(pids: number[], ms = 8000): Promise<number[]> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (!pids.some((p) => this.alive(p))) return [];
      await new Promise((r) => setTimeout(r, 50));
    }
    return pids.filter((p) => this.alive(p));
  }
  async until(
    what: string,
    check: () => Promise<boolean> | boolean,
    ms = 20_000,
  ): Promise<void> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await check()) return;
      await new Promise((r) => setTimeout(r, 40));
    }
    throw new Failure(`Timed out waiting for ${what}.`);
  }
  disposeAll(): void {
    for (const s of this.sessions) s.dispose();
  }
}
export const tmpRoot = (): string => tmpdir();
