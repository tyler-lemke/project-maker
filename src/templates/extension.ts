import { titleOf } from "../domain/profile.js";
import type { FileMap, TemplateContext } from "./types.js";
import { jsonFile } from "./types.js";

/**
 * WXT browser-extension starter: one codebase for Chrome, Edge and Firefox.
 * Entrypoints stay thin; the testable behavior lives in src/ and shared/.
 */
export function extensionFiles(ctx: TemplateContext): FileMap {
  const name = ctx.recommendation.profile.name;
  const title = titleOf(name);
  return {
    "wxt.config.ts": `import { defineConfig } from "wxt";

// One manifest function produces the Chrome/Edge and Firefox manifests.
export default defineConfig({
  manifestVersion: 3,
  manifest: ({ browser }) => ({
    name: ${JSON.stringify(title)},
    description: "A little structure for your next good idea.",
    // Least privilege: add a permission only with a written reason in docs/EXTENSION.md.
    permissions: ["storage"],
    content_security_policy: {
      extension_pages: "script-src 'self'; object-src 'self'; base-uri 'none'",
    },
    ...(browser === "firefox"
      ? {
          browser_specific_settings: {
            gecko: {
              // Replace with an address you control before publishing to addons.mozilla.org.
              id: ${JSON.stringify(`${name}@example.com`)},
              strict_min_version: "140.0",
              // New Firefox extensions must declare data collection. Telemetry would need an optional entry and consent UI.
              data_collection_permissions: { required: ["none"] },
            },
            gecko_android: { strict_min_version: "142.0" },
          },
        }
      : { minimum_chrome_version: "120" }),
  }),
  zip: {
    sourcesRoot: ".",
    excludeSources: [".output/**", ".wxt/**", "node_modules/**", ".env*"],
  },
});
`,
    "entrypoints/background.ts": `import { browser } from "wxt/browser";
import { defineBackground } from "wxt/utils/define-background";
import { createHandler } from "../src/background/handler";
import { taskStore } from "../src/storage/tasks";

// MV3 service workers stop when idle: keep no state in memory, persist everything in storage,
// and register listeners synchronously on every start.
export default defineBackground(() => {
  const handle = createHandler(taskStore);
  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    // Accept messages only from this extension's own pages.
    if (sender.id !== browser.runtime.id) return false;
    void handle(message).then(sendResponse);
    return true; // The response is asynchronous; this form works on every supported browser version.
  });
});
`,
    "src/schemas/messages.ts": `import * as v from "valibot";

// Every message crossing a trust boundary is validated at runtime, not only typed.
// Unknown keys are rejected. If you add a URL field, allow-list its scheme as well:
// v.url() alone accepts javascript: and data: URLs.
const title = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(200));
const id = v.pipe(v.string(), v.minLength(1), v.maxLength(100));

export const MessageSchema = v.variant("type", [
  v.strictObject({ type: v.literal("tasks:list") }),
  v.strictObject({ type: v.literal("tasks:add"), title }),
  v.strictObject({ type: v.literal("tasks:toggle"), id, completed: v.boolean() }),
  v.strictObject({ type: v.literal("tasks:remove"), id }),
]);
export type Message = v.InferOutput<typeof MessageSchema>;

export function parseMessage(
  input: unknown,
): { success: true; output: Message } | { success: false } {
  const result = v.safeParse(MessageSchema, input);
  return result.success ? { success: true, output: result.output } : { success: false };
}
`,
    "src/storage/tasks.ts": `import { storage } from "wxt/utils/storage";
import { parseTasks, type Task } from "../../shared/tasks";

// A versioned item: bump \`version\` and add a migration when the stored shape changes.
const item = storage.defineItem<Task[]>("local:tasks", {
  fallback: [],
  version: 1,
});

export interface TaskStore {
  read(): Promise<Task[]>;
  write(tasks: Task[]): Promise<void>;
}

export const taskStore: TaskStore = {
  // Corrupt data throws instead of being replaced, so a bad value is never silently overwritten.
  async read() {
    return parseTasks(await item.getValue());
  },
  async write(tasks) {
    await item.setValue(tasks);
  },
};
`,
    "src/background/handler.ts": `import { createTask, updateTask, type Task } from "../../shared/tasks";
import { parseMessage } from "../schemas/messages";
import type { TaskStore } from "../storage/tasks";

export type Reply = { ok: true; tasks: Task[] } | { ok: false; error: string };
export interface Environment {
  id(): string;
  now(): string;
}
const live: Environment = {
  id: () => crypto.randomUUID(),
  now: () => new Date().toISOString(),
};

export function createHandler(store: TaskStore, env: Environment = live) {
  // Messages can arrive together; applying them one at a time prevents lost updates.
  let queue: Promise<unknown> = Promise.resolve();
  async function apply(raw: unknown): Promise<Reply> {
    const parsed = parseMessage(raw);
    if (!parsed.success) return { ok: false, error: "Invalid message." };
    const message = parsed.output;
    try {
      const tasks = await store.read();
      switch (message.type) {
        case "tasks:list":
          return { ok: true, tasks };
        case "tasks:add": {
          const next = [createTask(message.title, env.id(), env.now()), ...tasks];
          await store.write(next);
          return { ok: true, tasks: next };
        }
        case "tasks:toggle": {
          if (!tasks.some((task) => task.id === message.id)) throw new Error("Task not found.");
          const next = tasks.map((task) => (task.id === message.id ? updateTask(task, message.completed) : task));
          await store.write(next);
          return { ok: true, tasks: next };
        }
        case "tasks:remove": {
          if (!tasks.some((task) => task.id === message.id)) throw new Error("Task not found.");
          const next = tasks.filter((task) => task.id !== message.id);
          await store.write(next);
          return { ok: true, tasks: next };
        }
      }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "Request failed." };
    }
  }
  return (raw: unknown): Promise<Reply> => {
    const run = queue.then(() => apply(raw));
    queue = run.catch(() => undefined);
    return run;
  };
}
`,
    "entrypoints/popup/index.html": `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="manifest.type" content="browser_action" />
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
    <script type="module" src="./main.ts"></script>
  </body>
</html>
`,
    "entrypoints/popup/main.ts": `import { browser } from "wxt/browser";
import type { Reply } from "../../src/background/handler";
import type { Message } from "../../src/schemas/messages";
import type { Task } from "../../shared/tasks";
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

// The popup holds no state of its own: the background worker is the source of truth.
async function send(message: Message): Promise<Task[]> {
  const reply = (await browser.runtime.sendMessage(message)) as Reply | undefined;
  if (!reply?.ok) throw new Error(reply?.error ?? "The extension background did not respond.");
  return reply.tasks;
}

async function act(message: Message): Promise<boolean> {
  try {
    render(await send(message));
    status.textContent = "";
    return true;
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : "Something went wrong.";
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
  box.addEventListener("change", () => void act({ type: "tasks:toggle", id: task.id, completed: box.checked }));
  const label = document.createElement("span");
  label.textContent = task.title;
  if (task.completed) label.className = "done";
  const remove = document.createElement("button");
  remove.type = "button";
  remove.textContent = "Remove";
  remove.addEventListener("click", () => void act({ type: "tasks:remove", id: task.id }));
  item.append(box, label, remove);
  return item;
}

function render(tasks: Task[]): void {
  list.replaceChildren(...tasks.map(row));
  empty.hidden = tasks.length > 0;
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  void act({ type: "tasks:add", title: input.value }).then((saved) => {
    if (saved) input.value = "";
  });
});
void act({ type: "tasks:list" });
`,
    "entrypoints/popup/style.css": `:root { color-scheme: light dark; font: 14px/1.4 system-ui, sans-serif; }
body { min-width: 320px; margin: 0; }
main { padding: 12px 16px; }
h1 { font-size: 16px; margin: 0 0 8px; }
form { display: grid; grid-template-columns: 1fr auto; gap: 4px 8px; }
form label { grid-column: 1 / -1; font-size: 12px; }
ul { list-style: none; margin: 12px 0 0; padding: 0; }
li { display: flex; align-items: center; gap: 8px; padding: 4px 0; }
li span { flex: 1; overflow-wrap: anywhere; }
.done { text-decoration: line-through; opacity: 0.6; }
#status { color: #b3261e; min-height: 1em; margin: 8px 0 0; }
`,
    "vitest.config.ts": `import { defineConfig } from "vitest/config";
import { WxtVitest } from "wxt/testing/vitest-plugin";

// WxtVitest swaps in the in-memory fake browser so extension code runs without a real browser.
export default defineConfig({
  plugins: [WxtVitest()],
  test: {
    include: ["tests/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["shared/tasks.ts"],
      thresholds: { statements: 95, branches: 90, functions: 100, lines: 95 },
    },
  },
});
`,
    "tsconfig.json": jsonFile({
      extends: "./.wxt/tsconfig.json",
      compilerOptions: {
        strict: true,
        noUncheckedIndexedAccess: true,
        noEmit: true,
      },
      include: [
        ".wxt/wxt.d.ts",
        "entrypoints",
        "src",
        "shared",
        "tests",
        "wxt.config.ts",
        "vitest.config.ts",
      ],
    }),
    ".gitignore":
      "node_modules/\ndist/\n.output/\n.wxt/\nweb-ext-artifacts/\ncoverage/\ndata/\n.env\n*.db*\n.DS_Store\n",
    "tests/messages.test.ts": `import { describe, expect, it } from "vitest";
import { parseMessage } from "../src/schemas/messages";

describe("message validation", () => {
  it("accepts every supported message and trims titles", () => {
    expect(parseMessage({ type: "tasks:list" }).success).toBe(true);
    expect(parseMessage({ type: "tasks:add", title: "  Ship  " })).toEqual({
      success: true,
      output: { type: "tasks:add", title: "Ship" },
    });
    expect(parseMessage({ type: "tasks:toggle", id: "1", completed: true }).success).toBe(true);
    expect(parseMessage({ type: "tasks:remove", id: "1" }).success).toBe(true);
  });
  it("rejects unknown types, extra keys, wrong types and oversized values", () => {
    for (const message of [
      null,
      "tasks:list",
      {},
      { type: "tasks:unknown" },
      { type: "tasks:list", extra: true },
      { type: "tasks:add", title: "" },
      { type: "tasks:add", title: "   " },
      { type: "tasks:add", title: "x".repeat(201) },
      { type: "tasks:add", title: 42 },
      { type: "tasks:toggle", id: "1", completed: "yes" },
      { type: "tasks:remove", id: "x".repeat(101) },
    ])
      expect(parseMessage(message).success, JSON.stringify(message)).toBe(false);
  });
});
`,
    "tests/handler.test.ts": `import { describe, expect, it } from "vitest";
import { createHandler } from "../src/background/handler";
import type { TaskStore } from "../src/storage/tasks";
import type { Task } from "../shared/tasks";

function memory(initial: Task[] = []): TaskStore & { tasks: Task[]; writes: number } {
  const store = {
    tasks: initial,
    writes: 0,
    async read() {
      await Promise.resolve();
      return store.tasks;
    },
    async write(tasks: Task[]) {
      await Promise.resolve();
      store.writes += 1;
      store.tasks = tasks;
    },
  };
  return store;
}
let counter = 0;
const env = { id: () => "task-" + ++counter, now: () => "2026-01-01T00:00:00.000Z" };

describe("background handler", () => {
  it("adds, completes and removes tasks through validated messages", async () => {
    const store = memory();
    const handle = createHandler(store, env);
    const added = await handle({ type: "tasks:add", title: "  Ship  " });
    expect(added).toMatchObject({ ok: true, tasks: [{ title: "Ship", completed: false }] });
    const id = store.tasks[0]?.id ?? "";
    expect(await handle({ type: "tasks:toggle", id, completed: true })).toMatchObject({
      ok: true,
      tasks: [{ completed: true }],
    });
    expect(await handle({ type: "tasks:remove", id })).toEqual({ ok: true, tasks: [] });
    expect(await handle({ type: "tasks:list" })).toEqual({ ok: true, tasks: [] });
  });
  it("rejects malformed messages without touching storage", async () => {
    const store = memory();
    const handle = createHandler(store, env);
    for (const message of [null, { type: "tasks:add" }, { type: "tasks:list", extra: 1 }, { type: "tasks:add", title: "" }])
      expect(await handle(message)).toEqual({ ok: false, error: "Invalid message." });
    expect(store.writes).toBe(0);
  });
  it("reports unknown tasks and keeps stored data intact", async () => {
    const store = memory();
    const handle = createHandler(store, env);
    expect(await handle({ type: "tasks:toggle", id: "missing", completed: true })).toEqual({
      ok: false,
      error: "Task not found.",
    });
    expect(await handle({ type: "tasks:remove", id: "missing" })).toEqual({ ok: false, error: "Task not found." });
    expect(store.writes).toBe(0);
  });
  it("applies simultaneous messages one at a time so no update is lost", async () => {
    const store = memory();
    const handle = createHandler(store, env);
    await Promise.all(["a", "b", "c"].map((title) => handle({ type: "tasks:add", title })));
    expect(store.tasks.map((task) => task.title).sort()).toEqual(["a", "b", "c"]);
  });
  it("surfaces storage failures as replies and keeps working afterwards", async () => {
    const store = memory();
    const handle = createHandler({ ...store, read: () => Promise.reject(new Error("Saved tasks are invalid.")) }, env);
    expect(await handle({ type: "tasks:list" })).toEqual({ ok: false, error: "Saved tasks are invalid." });
    expect(await handle({ type: "tasks:list" })).toEqual({ ok: false, error: "Saved tasks are invalid." });
  });
});
`,
    "tests/storage.test.ts": `import { beforeEach, describe, expect, it } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { createTask } from "../shared/tasks";
import { taskStore } from "../src/storage/tasks";

describe("versioned extension storage", () => {
  beforeEach(() => fakeBrowser.reset());
  it("starts empty and persists tasks in local extension storage", async () => {
    expect(await taskStore.read()).toEqual([]);
    await taskStore.write([createTask("Ship", "1", "today")]);
    expect(await taskStore.read()).toHaveLength(1);
    expect((await fakeBrowser.storage.local.get("tasks")).tasks).toHaveLength(1);
  });
  it("refuses corrupt stored data instead of replacing it", async () => {
    await fakeBrowser.storage.local.set({ tasks: "broken" });
    await expect(taskStore.read()).rejects.toThrow(/invalid/i);
    expect((await fakeBrowser.storage.local.get("tasks")).tasks).toBe("broken");
  });
});
`,
    "docs/EXTENSION.md": `# ${title} extension guide

Built with [WXT](https://wxt.dev/) (Manifest V3) for Chrome, Edge and Firefox from one codebase.
Project Maker did not run this extension in a real browser; load it yourself (see README) before relying on it.

## Layout

- \`entrypoints/\` thin wiring only: register listeners, call into \`src/\`.
- \`src/schemas/\` Valibot schemas for every message that crosses a trust boundary.
- \`src/background/\` the message handler. The service worker is the source of truth; pages ask it for data.
- \`src/storage/\` versioned storage items.
- \`shared/\` pure domain logic with no \`browser.*\` imports. Everything testable without a browser lives here.

## Permissions

Only \`storage\` is requested. Add a permission only with a written reason here. Prefer \`optional_host_permissions\`
requested at runtime from a user action over install-time host access, and never request \`<all_urls>\` by default.
Review \`.output/*/manifest.json\` before every release.

## Service worker

Manifest V3 workers stop when idle. Keep no state in memory, persist in storage, register event listeners synchronously
at startup (WXT runs \`defineBackground\` at the top level), and design alarms for a minimum period of 30 seconds.
The handler applies messages one at a time so simultaneous requests cannot overwrite each other.

## Messages

Types alone do not protect a boundary. Messages are checked with Valibot strict objects and the background ignores any
sender that is not this extension. If you add a URL field, allow-list the scheme (\`v.url()\` alone accepts \`javascript:\`).
Keep payloads JSON-safe: Chrome serializes messages as JSON while Firefox uses structured clone.

## Storage

\`storage.defineItem\` carries a \`version\`. Change the stored shape by raising the version and adding a migration.
Corrupt stored data is surfaced, not overwritten.

## Firefox

New Firefox extensions must declare \`data_collection_permissions\`; this starter declares \`required: ["none"]\`.
Telemetry or crash reporting counts as collection and must be optional with a consent screen. Replace the placeholder
\`gecko.id\` in \`wxt.config.ts\` with an address you control. Android needs Firefox 142 or later.

## Release

1. \`npm run check\` and \`npm run build\`, then \`npm run build:firefox\`.
2. \`npm run zip\` (Chrome and Edge) and \`npm run zip:firefox\` (also writes the sources archive Mozilla reviews).
3. Add icons and a store listing, complete each store's privacy and permission disclosures, and use a dedicated publisher account.
4. Prefer a staged rollout. Publishing with \`wxt submit\` is available once store credentials exist; this starter stores none.

## Not included

Add these when the product needs them: end-to-end tests in a real Chromium (Playwright supports Chromium extensions but
not Firefox; use WebDriver BiDi for Firefox), a CI matrix for the three browser targets, \`web-ext lint\`, a side panel or
options page, content scripts, SBOM and provenance, and consent-gated telemetry. Enterprise-managed deployment needs
browser policy templates and a private or unlisted store channel.
`,
  };
}
