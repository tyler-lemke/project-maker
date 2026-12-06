import type { QualityTier } from "../domain/catalog.js";
import { titleOf } from "../domain/profile.js";
import { desktopRustFiles } from "./desktop-rust.js";
import type { FileMap, TemplateContext } from "./types.js";
import { jsonFile } from "./types.js";

const iconPaths = [
  "icons/32x32.png",
  "icons/128x128.png",
  "icons/128x128@2x.png",
  "icons/icon.png",
  "icons/icon.icns",
  "icons/icon.ico",
];

/** npm scripts for the Rust side. The TypeScript tools come from the shared package builder. */
export function desktopScripts(
  name: string,
  tier: QualityTier,
): Record<string, string> {
  const core = `${name}-core`;
  const tools = tier !== "prototype";
  const strict = tier === "production" || tier === "rigorous";
  const scripts: Record<string, string> = {
    "dev:web": "vite",
    "build:web": "tsc --noEmit && vite build",
    icons: "node --import tsx scripts/make-icons.ts",
    tauri: "tauri",
    dev: "npm run icons && tauri dev",
    build: "npm run icons && tauri build --no-bundle",
    bundle: "npm run icons && tauri build",
    "test:rust":
      tier === "rigorous" ? "cargo test --workspace" : `cargo test -p ${core}`,
  };
  if (tools) {
    scripts["lint:rust"] = strict
      ? "cargo clippy --workspace --all-targets -- -D warnings && cargo clippy --workspace -- -D warnings -D clippy::unwrap_used -D clippy::expect_used"
      : "cargo clippy --workspace --all-targets -- -D warnings";
    scripts["format:rust"] = "cargo fmt --all";
  }
  if (tier === "rigorous") scripts["audit:rust"] = "cargo audit";
  scripts["check:rust"] = tools
    ? "npm run test:rust && npm run lint:rust"
    : "npm run test:rust";
  return scripts;
}

export function desktopFiles(ctx: TemplateContext): FileMap {
  const name = ctx.recommendation.profile.name;
  const title = titleOf(name);
  const csp =
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src ipc: http://ipc.localhost";
  // The Vite dev server needs inline styles and a websocket for hot reload.
  const devCsp =
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ipc: http://ipc.localhost ws://127.0.0.1:1420";
  return {
    ...desktopRustFiles(name, ctx.catalog.versions),
    ".gitignore":
      "node_modules/\ndist/\ntarget/\nsrc-tauri/gen/\ncoverage/\ndata/\n.env\n*.db*\n.DS_Store\n",
    "src-tauri/tauri.conf.json": jsonFile({
      $schema: "https://schema.tauri.app/config/2",
      productName: title,
      version: "0.1.0",
      // Replace with a reverse-domain identifier you own before shipping installers.
      identifier: `com.example.${name}`,
      build: {
        beforeDevCommand: "npm run dev:web",
        devUrl: "http://127.0.0.1:1420",
        beforeBuildCommand: "npm run build:web",
        frontendDist: "../dist",
      },
      app: {
        withGlobalTauri: false,
        windows: [
          {
            title,
            width: 800,
            height: 640,
            minWidth: 420,
            minHeight: 360,
          },
        ],
        security: { csp, devCsp },
      },
      bundle: { active: true, targets: "all", icon: iconPaths },
    }),
    "src-tauri/capabilities/default.json": jsonFile({
      $schema: "../gen/schemas/desktop-schema.json",
      identifier: "default",
      description:
        "The main window may use the core Tauri APIs only. Add a permission here with a written reason in docs/DESKTOP.md.",
      windows: ["main"],
      permissions: ["core:default"],
    }),
    "index.html": `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${title}</title>
  </head>
  <body>
    <main>
      <h1>${title}</h1>
      <form id="add">
        <label for="title">New task</label>
        <input id="title" name="title" maxlength="200" autocomplete="off" required />
        <button type="submit">Add</button>
      </form>
      <p id="status" role="status" aria-live="polite"></p>
      <p id="empty" hidden>No tasks yet. Add your first idea.</p>
      <ul id="tasks"></ul>
    </main>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
`,
    "vite.config.ts": `import { defineConfig } from "vite";

// Tauri loads the dev server from a fixed address and expects readable terminal output.
export default defineConfig({
  clearScreen: false,
  server: { host: "127.0.0.1", port: 1420, strictPort: true },
  build: { outDir: "dist", target: "es2022", emptyOutDir: true },
});
`,
    "src/api.ts": `import { normalizeTitle, parseTasks, type Task } from "../shared/tasks.js";

/** The part of Tauri's invoke the frontend uses. Tests pass a fake. */
export type Invoke = (
  command: string,
  args?: Record<string, unknown>,
) => Promise<unknown>;

export interface TaskApi {
  list(): Promise<Task[]>;
  add(title: string): Promise<Task[]>;
  setCompleted(id: string, completed: boolean): Promise<Task[]>;
  remove(id: string): Promise<Task[]>;
}

// Replies cross the Rust boundary, so they are validated like any other external input.
export function createTaskApi(invoke: Invoke): TaskApi {
  const tasks = async (command: string, args?: Record<string, unknown>): Promise<Task[]> =>
    parseTasks(await invoke(command, args));
  return {
    list: () => tasks("list_tasks"),
    // The title is checked here for fast feedback; the Rust core enforces the same rule.
    // async, so an invalid title rejects the promise instead of throwing before one exists.
    add: async (title) => tasks("create_task", { title: normalizeTitle(title) }),
    setCompleted: (id, completed) => tasks("set_task_completed", { id, completed }),
    remove: (id) => tasks("delete_task", { id }),
  };
}

export function messageOf(error: unknown): string {
  if (typeof error === "string" && error) return error;
  if (error instanceof Error && error.message) return error.message;
  return "Something went wrong.";
}
`,
    "src/main.ts": `import { invoke } from "@tauri-apps/api/core";
import type { Task } from "../shared/tasks.js";
import { createTaskApi, messageOf } from "./api.js";
import "./style.css";

function element<T extends Element>(selector: string): T {
  const found = document.querySelector<T>(selector);
  if (!found) throw new Error("Missing element " + selector);
  return found;
}
const form = element<HTMLFormElement>("#add");
const input = element<HTMLInputElement>("#title");
const list = element<HTMLUListElement>("#tasks");
const empty = element<HTMLParagraphElement>("#empty");
const status = element<HTMLParagraphElement>("#status");
const api = createTaskApi(invoke);

// The Rust core owns the data; the window renders whatever it returns.
async function act(change: () => Promise<Task[]>): Promise<boolean> {
  try {
    render(await change());
    status.textContent = "";
    return true;
  } catch (error) {
    status.textContent = messageOf(error);
    return false;
  }
}

// Text is always assigned with textContent; task titles are never parsed as HTML.
function row(task: Task): HTMLLIElement {
  const item = document.createElement("li");
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = task.completed;
  box.setAttribute("aria-label", "Complete " + task.title);
  box.addEventListener("change", () => void act(() => api.setCompleted(task.id, box.checked)));
  const label = document.createElement("span");
  label.textContent = task.title;
  if (task.completed) label.className = "done";
  const remove = document.createElement("button");
  remove.type = "button";
  remove.textContent = "Remove";
  remove.addEventListener("click", () => void act(() => api.remove(task.id)));
  item.append(box, label, remove);
  return item;
}

function render(tasks: Task[]): void {
  list.replaceChildren(...tasks.map(row));
  empty.hidden = tasks.length > 0;
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  void act(() => api.add(input.value)).then((saved) => {
    if (saved) input.value = "";
  });
});
void act(() => api.list());
`,
    "src/style.css": `:root { color-scheme: light dark; font: 14px/1.5 system-ui, sans-serif; }
body { margin: 0; }
main { max-width: 640px; margin: 0 auto; padding: 24px; }
h1 { font-size: 20px; margin: 0 0 16px; }
form { display: grid; grid-template-columns: 1fr auto; gap: 4px 8px; }
form label { grid-column: 1 / -1; font-size: 12px; }
ul { list-style: none; margin: 16px 0 0; padding: 0; }
li { display: flex; align-items: center; gap: 8px; padding: 6px 0; }
li span { flex: 1; overflow-wrap: anywhere; }
.done { text-decoration: line-through; opacity: 0.6; }
#status { color: #b3261e; min-height: 1em; margin: 8px 0 0; }
`,
    "scripts/icons.ts": `import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";

// Placeholder app icons so the project compiles and bundles on first run.
// Replace them with real artwork: npm run tauri -- icon path/to/logo.png
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const COLOR = [0x1f, 0x6f, 0xeb, 0xff] as const;

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

/** A square, solid-colour RGBA PNG. */
export function solidPng(size: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.writeUInt8(8, 8); // bit depth
  header.writeUInt8(6, 9); // RGBA
  const row = Buffer.alloc(1 + size * 4); // a zero filter byte, then pixels
  for (let x = 0; x < size; x += 1) Buffer.from(COLOR).copy(row, 1 + x * 4);
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** A Windows icon holding one 256x256 PNG image. */
export function pngIco(png: Buffer): Buffer {
  const directory = Buffer.alloc(22);
  directory.writeUInt16LE(1, 2); // type: icon
  directory.writeUInt16LE(1, 4); // one image
  // Width and height 0 mean 256. Planes 1, 32 bits per pixel.
  directory.writeUInt16LE(1, 10);
  directory.writeUInt16LE(32, 12);
  directory.writeUInt32LE(png.length, 14);
  directory.writeUInt32LE(22, 18); // image offset
  return Buffer.concat([directory, png]);
}

function icnsElement(type: string, png: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.write(type, 0, "ascii");
  header.writeUInt32BE(8 + png.length, 4);
  return Buffer.concat([header, png]);
}

/** A macOS icon with 128 and 256 pixel PNG images. */
export function pngIcns(small: Buffer, large: Buffer): Buffer {
  const elements = Buffer.concat([icnsElement("ic07", small), icnsElement("ic08", large)]);
  const header = Buffer.alloc(8);
  header.write("icns", 0, "ascii");
  header.writeUInt32BE(8 + elements.length, 4);
  return Buffer.concat([header, elements]);
}

export function placeholderIcons(): Record<string, Buffer> {
  const sizes = new Map(
    [32, 128, 256, 512].map((size): [number, Buffer] => [size, solidPng(size)]),
  );
  const png = (size: number): Buffer => sizes.get(size) ?? solidPng(size);
  return {
    "32x32.png": png(32),
    "128x128.png": png(128),
    "128x128@2x.png": png(256),
    "icon.png": png(512),
    "icon.ico": pngIco(png(256)),
    "icon.icns": pngIcns(png(128), png(256)),
  };
}

/** Writes only the icons that do not exist, so real artwork is never replaced. */
export async function writeMissingIcons(directory: string): Promise<string[]> {
  await mkdir(directory, { recursive: true });
  const written: string[] = [];
  for (const [name, data] of Object.entries(placeholderIcons())) {
    try {
      await writeFile(join(directory, name), data, { flag: "wx" });
      written.push(name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  return written;
}
`,
    "scripts/make-icons.ts": `import { fileURLToPath } from "node:url";
import { writeMissingIcons } from "./icons.js";

const created = await writeMissingIcons(
  fileURLToPath(new URL("../src-tauri/icons/", import.meta.url)),
);
console.log(
  created.length
    ? "Created placeholder icons: " + created.join(", ")
    : "Icons already present.",
);
`,
    "tests/api.test.ts": `import { describe, expect, it } from "vitest";
import { createTaskApi, messageOf } from "../src/api.js";

const task = { id: "task-1", title: "Ship", completed: false, createdAt: "2026-01-01T00:00:00Z" };
function fake(reply: unknown) {
  const calls: { command: string; args?: Record<string, unknown> }[] = [];
  return {
    calls,
    invoke: async (command: string, args?: Record<string, unknown>) => {
      calls.push({ command, ...(args ? { args } : {}) });
      return reply;
    },
  };
}

describe("task commands", () => {
  it("lists tasks through the Rust command and validates the reply", async () => {
    const { invoke, calls } = fake([task]);
    expect(await createTaskApi(invoke).list()).toEqual([task]);
    expect(calls).toEqual([{ command: "list_tasks" }]);
  });
  it("trims a title before sending it and refuses a blank one without calling Rust", async () => {
    const { invoke, calls } = fake([task]);
    const api = createTaskApi(invoke);
    await api.add("  Ship  ");
    expect(calls).toEqual([{ command: "create_task", args: { title: "Ship" } }]);
    await expect(api.add("   ")).rejects.toThrow(/title/i);
    expect(calls).toHaveLength(1);
  });
  it("sends completion changes and removals by id", async () => {
    const { invoke, calls } = fake([]);
    const api = createTaskApi(invoke);
    await api.setCompleted("task-1", true);
    await api.remove("task-1");
    expect(calls).toEqual([
      { command: "set_task_completed", args: { id: "task-1", completed: true } },
      { command: "delete_task", args: { id: "task-1" } },
    ]);
  });
  it("rejects a reply that is not a list of tasks", async () => {
    for (const reply of [null, {}, [{ id: 1 }], [{ ...task, createdAt: 5 }]])
      await expect(createTaskApi(fake(reply).invoke).list()).rejects.toThrow();
  });
  it("turns command failures into readable messages", () => {
    expect(messageOf("Task not found.")).toBe("Task not found.");
    expect(messageOf(new Error("Broken"))).toBe("Broken");
    expect(messageOf(undefined)).toBe("Something went wrong.");
    expect(messageOf("")).toBe("Something went wrong.");
  });
});
`,
    "tests/icons.test.ts": `import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { placeholderIcons, solidPng, writeMissingIcons } from "../scripts/icons.js";

/** Reads a PNG's chunks, checking each checksum the way a decoder would. */
function chunks(png: Buffer): { type: string; data: Buffer }[] {
  expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const found: { type: string; data: Buffer }[] = [];
  for (let offset = 8; offset < png.length; ) {
    const length = png.readUInt32BE(offset);
    const type = png.toString("ascii", offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + length);
    expect(png.readUInt32BE(offset + 8 + length)).toBe(crc32(png.subarray(offset + 4, offset + 8 + length)));
    found.push({ type, data });
    offset += 12 + length;
  }
  return found;
}

describe("placeholder icons", () => {
  it("builds a valid square RGBA PNG whose pixels decode to the right size", () => {
    const parts = chunks(solidPng(32));
    expect(parts.map((part) => part.type)).toEqual(["IHDR", "IDAT", "IEND"]);
    const header = parts[0]?.data ?? Buffer.alloc(0);
    expect([header.readUInt32BE(0), header.readUInt32BE(4), header[8], header[9]]).toEqual([32, 32, 8, 6]);
    expect(inflateSync(parts[1]?.data ?? Buffer.alloc(0)).length).toBe(32 * (1 + 32 * 4));
  });
  it("wraps PNG data in consistent Windows and macOS containers", () => {
    const icons = placeholderIcons();
    const ico = icons["icon.ico"] ?? Buffer.alloc(0);
    expect([ico.readUInt16LE(0), ico.readUInt16LE(2), ico.readUInt16LE(4)]).toEqual([0, 1, 1]);
    expect(ico.readUInt32LE(14) + ico.readUInt32LE(18)).toBe(ico.length);
    chunks(ico.subarray(ico.readUInt32LE(18)));
    const icns = icons["icon.icns"] ?? Buffer.alloc(0);
    expect(icns.toString("ascii", 0, 4)).toBe("icns");
    expect(icns.readUInt32BE(4)).toBe(icns.length);
    expect(icns.toString("ascii", 8, 12)).toBe("ic07");
  });
  it("creates missing icons and never replaces existing artwork", async () => {
    const directory = await mkdtemp(join(tmpdir(), "icons-"));
    try {
      await writeFile(join(directory, "icon.png"), "my real logo");
      const written = await writeMissingIcons(directory);
      expect(written).not.toContain("icon.png");
      expect(written).toContain("icon.ico");
      expect(await readFile(join(directory, "icon.png"), "utf8")).toBe("my real logo");
      expect(await writeMissingIcons(directory)).toEqual([]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
`,
    "docs/DESKTOP.md": `# ${title} desktop guide

A [Tauri 2](https://v2.tauri.app/) desktop application: a Rust core, a thin Tauri shell and a TypeScript window.
Project Maker did not compile this project's Rust or launch its window. Run \`npm run check\` and \`npm run dev\` on
each operating system you ship to before relying on it.

## Prerequisites

- Node.js 24+ and npm.
- The Rust toolchain from [rustup](https://rustup.rs/). \`rust-toolchain.toml\` pins version ${ctx.catalog.versions.rust} and rustup installs it on first use.
- Your platform's Tauri prerequisites: [macOS, Windows and Linux system libraries](https://v2.tauri.app/start/prerequisites/).
- Optional, for the strictest tier: \`cargo install cargo-audit --locked\`.

## Layout

- \`crates/core\` holds the task rules and persistence. It has no UI or Tauri code and forbids \`unsafe\`, so \`cargo test\` runs anywhere.
- \`src-tauri\` is the shell: it opens the window, resolves the app-data folder and exposes four commands.
- \`src\` is the window. It holds no data of its own; it asks the Rust commands and renders the answer.
- \`shared\` validates everything that crosses from Rust to the window, so a malformed reply is rejected.

Dependencies point one way: \`crates/core\` <- \`src-tauri\` <- window. Add a port (trait) only where a second implementation or a test seam exists.

## Commands

- \`npm run dev\` starts Vite and the desktop window with hot reload.
- \`npm run check\` runs the TypeScript checks (\`check:frontend\`) and the Rust checks (\`check:rust\`).
- \`npm run build\` produces a release binary without installers. \`npm run bundle\` produces installers for the current operating system.
- \`npm run icons\` writes placeholder icons only where none exist. Replace them with \`npm run tauri -- icon path/to/logo.png\`.

## Security

The window may call only the four commands registered in \`src-tauri/src/main.rs\`, and \`src-tauri/capabilities/default.json\`
grants it \`core:default\` and nothing else: no file-system, shell or network plugin. Add a permission only with a written reason here.
The content security policy allows only this app's own scripts and styles and the Tauri IPC channel. The development policy
additionally permits inline styles and the Vite websocket; the production policy does not.
Never build HTML from task text: the window assigns \`textContent\`.

## Persistence

Tasks are one JSON file, \`tasks.json\`, in the operating system's per-user app-data folder for the identifier in \`tauri.conf.json\`.
Writes go to a temporary sibling that is flushed and renamed into place, so a crash cannot leave a half-written file.
A corrupt file is reported and never overwritten. Commands run one at a time under a lock so simultaneous clicks cannot lose updates.
Move to SQLite (for example rusqlite with embedded migrations) when you need queries, migrations or large data; keep it behind \`FileStore\`'s interface.

## Release

1. Replace \`identifier\` in \`src-tauri/tauri.conf.json\` and add real icons.
2. Commit \`Cargo.lock\`, then build in CI with \`--locked\` on a runner for each operating system you support.
3. Sign and notarize: Developer ID and notarization on macOS, a code-signing certificate on Windows. Unsigned installers trigger operating-system warnings.
4. If you add automatic updates, use the Tauri updater with a signing key kept outside the repository and enable its signed-version check so a manifest cannot force a downgrade.
5. Run \`cargo audit\` (rigorous tier) or an equivalent advisory check before each release.

## Not included

Add these when the product needs them: signing and notarization in CI, an updater and rollback plan, an out-of-process crash reporter
with consent, structured logging with a diagnostic export, SQLite, GUI end-to-end tests on every operating system, screen-reader checks
on every operating system, SBOM and provenance, and a plugin system (use WASM components if untrusted extensions are ever required).
`,
  };
}

/** Adds a path to the generated tsconfig include list. */
export function includePath(tsconfig: string, path: string): string {
  const config = JSON.parse(tsconfig) as { include?: string[] };
  config.include = [...new Set([...(config.include ?? []), path])];
  return jsonFile(config);
}
