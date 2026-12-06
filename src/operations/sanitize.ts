import { StringDecoder } from "node:string_decoder";
import { sanitizeLog } from "../setup/runner.js";
import { LIMITS } from "./limits.js";

/* eslint-disable no-control-regex */
const OSC = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g;
const CSI = /\u001b\[[0-?]*[ -/]*[@-~]?/g;
const ESCAPE = /\u001b[@-Z\\-_]?/g;
const CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
/* eslint-enable no-control-regex */

/**
 * Terminal-safe display text for any untrusted presentation value: control
 * sequences and C0/C1 characters are removed, tabs become two spaces. `changed`
 * lets callers label a preview whose original bytes contained controls.
 */
export function terminalSafe(value: string): {
  text: string;
  changed: boolean;
} {
  const text = value
    .replace(OSC, "")
    .replace(CSI, "")
    .replace(ESCAPE, "")
    .replace(/\t/g, "  ")
    .replace(CONTROLS, "");
  return { text, changed: text !== value.replace(/\t/g, "  ") };
}

/** Terminal-safe plus the shared credential redaction and exact supplied secrets. */
export function sanitizeLine(
  line: string,
  secrets: readonly string[] = [],
): string {
  // Secrets are removed first and again after control removal, so a value
  // interleaved with an escape sequence cannot survive either order.
  return sanitizeLog(terminalSafe(sanitizeLog(line, secrets)).text, secrets);
}

/** Redact every string inside a JSON-like value, preserving its shape. */
export function redactDeep<T>(value: T, secrets: readonly string[]): T {
  if (!secrets.length) return value;
  const walk = (item: unknown): unknown => {
    if (typeof item === "string") return sanitizeLog(item, secrets);
    if (Array.isArray(item)) return item.map(walk);
    if (item && typeof item === "object")
      return Object.fromEntries(
        Object.entries(item).map(([k, v]) => [k, walk(v)]),
      );
    return item;
  };
  return walk(value) as T;
}

export interface LineSanitizerOptions {
  secrets?: readonly string[];
  maxLineBytes?: number;
  emit: (line: string) => void;
  /** Called once per dropped overlong line, after its notice was emitted. */
  onDropped?: (bytes: number) => void;
}
/**
 * Incrementally decodes one byte stream and emits only complete, sanitized,
 * bounded logical lines. A partial line is never released early, so control
 * sequences and secrets split across chunk boundaries are handled whole. An
 * overlong line is replaced by one notice and discarded to its next boundary.
 */
export class LineSanitizer {
  private readonly decoder = new StringDecoder("utf8");
  private pending = "";
  private pendingBytes = 0;
  private dropping = false;
  private droppedBytes = 0;
  private skipLf = false;
  private readonly max: number;
  constructor(private readonly options: LineSanitizerOptions) {
    this.max = options.maxLineBytes ?? LIMITS.lineBytes;
  }
  write(chunk: Buffer | string): void {
    this.consume(typeof chunk === "string" ? chunk : this.decoder.write(chunk));
  }
  end(): void {
    this.consume(this.decoder.end());
    if (this.dropping) this.finishDrop();
    else if (this.pending) this.flushLine();
  }
  private consume(text: string): void {
    let start = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c !== "\n" && c !== "\r") continue;
      this.append(text.slice(start, i));
      start = i + 1;
      // CRLF is one boundary.
      if (c === "\n" && this.skipLf) {
        this.skipLf = false;
        continue;
      }
      this.skipLf = c === "\r";
      if (this.dropping) this.finishDrop();
      else this.flushLine();
    }
    if (start < text.length) {
      this.skipLf = false;
      this.append(text.slice(start));
    }
  }
  private append(part: string): void {
    if (!part) return;
    if (this.dropping) {
      this.droppedBytes += Buffer.byteLength(part);
      return;
    }
    const bytes = Buffer.byteLength(part);
    if (this.pendingBytes + bytes > this.max) {
      this.dropping = true;
      this.droppedBytes = this.pendingBytes + bytes;
      this.pending = "";
      this.pendingBytes = 0;
      return;
    }
    this.pending += part;
    this.pendingBytes += bytes;
  }
  private flushLine(): void {
    const line = this.pending;
    this.pending = "";
    this.pendingBytes = 0;
    this.options.emit(sanitizeLine(line, this.options.secrets));
  }
  private finishDrop(): void {
    this.options.emit(`[line dropped: longer than ${this.max} bytes]`);
    this.options.onDropped?.(this.droppedBytes);
    this.dropping = false;
    this.droppedBytes = 0;
  }
}

/**
 * Bounded display buffer. It keeps the newest lines within a byte budget and
 * counts what it discarded, so a UI can say so rather than silently scroll.
 */
export class LineRing {
  private readonly queue: string[] = [];
  private bytes = 0;
  discardedLines = 0;
  constructor(private readonly limit: number = LIMITS.uiRingBytes) {}
  push(line: string): void {
    const size = Buffer.byteLength(line) + 1;
    this.queue.push(line);
    this.bytes += size;
    while (this.bytes > this.limit && this.queue.length > 1) {
      this.bytes -= Buffer.byteLength(this.queue.shift()!) + 1;
      this.discardedLines++;
    }
  }
  get lines(): readonly string[] {
    return this.queue;
  }
  get size(): number {
    return this.bytes;
  }
}
