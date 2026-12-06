import { Screen } from "./screen.js";
import { spawnPty, type Pty, type PtyExit, type PtyModes } from "./pty.js";

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
const ANSI =
  // eslint-disable-next-line no-control-regex
  /\u001b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;
/** Transcript text safe to store: control sequences removed, bounded. */
export function sanitizeTranscript(raw: string, limit = 24_000): string {
  const text = raw.replace(ANSI, "").replace(CONTROL, "");
  return text.length > limit
    ? `[…${text.length - limit} chars omitted]${text.slice(-limit)}`
    : text;
}

export const KEYS = {
  enter: "\r",
  esc: "\u001b",
  tab: "\t",
  up: "\u001b[A",
  down: "\u001b[B",
  right: "\u001b[C",
  left: "\u001b[D",
  ctrlC: "\u0003",
  ctrlU: "\u0015",
  backspace: "\u007f",
} as const;

export interface SessionOptions {
  file: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  columns: number;
  rows: number;
  prefer?: "node-pty" | "posix-pty" | "auto";
}
export class Session {
  readonly screen: Screen;
  private raw = "";
  rawBytes = 0;
  exit: PtyExit | undefined;
  readonly actions: string[] = [];
  private constructor(
    private readonly pty: Pty,
    columns: number,
    rows: number,
  ) {
    this.screen = new Screen(columns, rows);
    pty.onData((data) => {
      this.rawBytes += Buffer.byteLength(data);
      // The raw tail is kept bounded; the screen model sees everything.
      this.raw = (this.raw + data).slice(-200_000);
      this.screen.write(data);
    });
    void pty.exited.then((e) => (this.exit = e));
  }
  static async start(options: SessionOptions): Promise<Session> {
    const pty = await spawnPty(
      {
        file: options.file,
        args: options.args,
        cwd: options.cwd,
        env: options.env,
        columns: options.columns,
        rows: options.rows,
      },
      options.prefer,
    );
    return new Session(pty, options.columns, options.rows);
  }
  get backend(): string {
    return this.pty.backend;
  }
  get pid(): number {
    return this.pty.pid;
  }
  text(): string {
    return this.screen.text();
  }
  lines(): string[] {
    return this.screen.lines();
  }
  /** The transcript tail with control sequences removed. */
  transcript(): string {
    return sanitizeTranscript(this.raw);
  }
  rawTail(): string {
    return this.raw;
  }
  async waitFor(
    what: string,
    predicate: (session: Session) => boolean,
    timeoutMs = 20_000,
  ): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (predicate(this)) return;
      if (Date.now() > deadline)
        throw new Error(
          `Timed out after ${timeoutMs} ms waiting for ${what}.\n--- screen ---\n${this.text()}\n--- end ---`,
        );
      await new Promise((r) => setTimeout(r, 25));
    }
  }
  waitForText(text: string | RegExp, timeoutMs?: number): Promise<void> {
    return this.waitFor(
      `text ${String(text)}`,
      (s) =>
        typeof text === "string"
          ? s.text().includes(text)
          : text.test(s.text()),
      timeoutMs,
    );
  }
  /** Type text or key sequences; waits for the screen to stop changing afterwards. */
  async type(data: string, note?: string): Promise<void> {
    this.actions.push(note ?? `type ${JSON.stringify(data.slice(0, 40))}`);
    this.pty.write(data);
    await this.settle();
  }
  /** The same key many times in quick succession, each as its own write. */
  async burst(key: keyof typeof KEYS, count: number, gapMs = 2): Promise<void> {
    this.actions.push(`burst ${key} x${count}`);
    for (let i = 0; i < count; i++) {
      this.pty.write(KEYS[key]);
      await new Promise((r) => setTimeout(r, gapMs));
    }
    await this.settle();
  }
  /** Hold a key down: one write every few milliseconds for the whole duration. */
  async mash(
    key: keyof typeof KEYS,
    durationMs: number,
    gapMs = 8,
  ): Promise<void> {
    this.actions.push(`mash ${key} for ${durationMs} ms`);
    const end = Date.now() + durationMs;
    while (Date.now() < end) {
      this.pty.write(KEYS[key]);
      await new Promise((r) => setTimeout(r, gapMs));
    }
    await this.settle();
  }
  async press(...keys: (keyof typeof KEYS)[]): Promise<void> {
    for (const key of keys) {
      this.actions.push(`press ${key}`);
      this.pty.write(KEYS[key]);
      await this.settle();
    }
  }
  /** Wait until output has been quiet briefly, driven by output rather than a fixed sleep. */
  async settle(quietMs = 60, maxMs = 3000): Promise<void> {
    const started = Date.now();
    let seen = this.rawBytes;
    let last = Date.now();
    while (Date.now() - started < maxMs) {
      await new Promise((r) => setTimeout(r, 15));
      if (this.rawBytes !== seen) {
        seen = this.rawBytes;
        last = Date.now();
      } else if (Date.now() - last >= quietMs) return;
    }
  }
  async resize(columns: number, rows: number): Promise<void> {
    this.actions.push(`resize ${columns}x${rows}`);
    this.screen.resize(columns, rows);
    this.pty.resize(columns, rows);
    await this.settle();
  }
  signal(name: "SIGINT" | "SIGTERM" | "SIGKILL"): void {
    this.actions.push(`signal ${name}`);
    this.pty.signal(name);
  }
  modes(): Promise<PtyModes> {
    return this.pty.modes();
  }
  async waitExit(timeoutMs = 20_000): Promise<PtyExit> {
    const result = await Promise.race([
      this.pty.exited,
      new Promise<undefined>((r) => setTimeout(() => r(undefined), timeoutMs)),
    ]);
    if (!result)
      throw new Error(
        `The process did not exit within ${timeoutMs} ms.\n--- screen ---\n${this.text()}\n--- end ---`,
      );
    await this.settle(40, 500);
    return result;
  }
  /** Every line fits the terminal, measured on the screen model. */
  fits(): boolean {
    return (
      this.screen.lines().length <= this.screen.rows &&
      this.screen.lines().every((l) => [...l].length <= this.screen.columns)
    );
  }
  dispose(): void {
    this.pty.dispose();
  }
}
