import type { FileMap, TemplateContext } from "./types.js";
import { jsonFile } from "./types.js";

export function cliStarterFiles(ctx: TemplateContext): FileMap {
  const name = ctx.recommendation.profile.name;
  return {
    "src/main.ts": `#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { Command } from "commander";
import { createTask, updateTask } from "../shared/tasks.js";
import { readTasks, changeTasks } from "./store.js";
const cli = new Command().name(${JSON.stringify(name)}).description("A little structure for your next good idea.").version("0.1.0").option("--data-file <path>", "Task data file", join(homedir(), ".config", ${JSON.stringify(name)}, "tasks.json")).option("--json", "Machine-readable output");
const file = () => resolve(String(cli.opts().dataFile));
function print(value: unknown) { if (cli.opts().json) console.log(JSON.stringify(value)); else if (Array.isArray(value)) { if (!value.length) console.log("No tasks yet. Add your first idea."); for (const task of value as {id:string;title:string;completed:boolean}[]) console.log((task.completed ? "[x] " : "[ ] ") + task.id + "  " + task.title); } else console.log(typeof value === "string" ? value : JSON.stringify(value,null,2)); }
cli.command("list").description("Show saved tasks").action(async () => print(await readTasks(file())));
cli.command("add <title>").description("Capture a new task").action(async (title: string) => { const task = createTask(title, randomUUID(), new Date().toISOString()); await changeTasks(file(), (tasks) => [task, ...tasks]); print(task); });
cli.command("done <id>").description("Complete a task").action(async (id: string) => { await changeTasks(file(), (tasks) => { if (!tasks.some((task) => task.id === id)) throw new Error("Task not found."); return tasks.map((task) => task.id === id ? updateTask(task,true) : task); }); print({id,completed:true}); });
cli.command("remove <id>").description("Remove a task").action(async (id: string) => { await changeTasks(file(), (tasks) => { if (!tasks.some((task) => task.id === id)) throw new Error("Task not found."); return tasks.filter((task) => task.id !== id); }); print({id,removed:true}); });
try { await cli.parseAsync(); } catch (error) { const message = error instanceof Error ? error.message : String(error); console.error(cli.opts().json ? JSON.stringify({error:message}) : "Error: "+message); process.exitCode=1; }
`,
    "src/store.ts": `import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { parseTasks, type Task } from "../shared/tasks.js";
export async function readTasks(file: string): Promise<Task[]> {
  try { return parseTasks(JSON.parse(await readFile(file,"utf8"))); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
}
export async function changeTasks(file: string, change: (tasks: Task[]) => Task[]): Promise<void> {
  await mkdir(dirname(file),{recursive:true});
  const lock = await open(file+".lock","wx").catch(() => { throw new Error("Data is locked by another process. If a process crashed, inspect and remove " + file + ".lock before retrying."); });
  const temporary = file+"."+randomUUID()+".tmp";
  try { const tasks = change(await readTasks(file)); const handle = await open(temporary,"wx"); try { await handle.writeFile(JSON.stringify(tasks,null,2)+"\\n"); await handle.sync(); } finally { await handle.close(); } await rename(temporary,file); }
  finally { await unlink(temporary).catch(() => {}); await lock.close(); await unlink(file+".lock"); }
}
`,
    "tsconfig.build.json": jsonFile({
      extends: "./tsconfig.json",
      compilerOptions: {
        noEmit: false,
        outDir: "dist",
        rootDir: ".",
        declaration: true,
      },
      include: ["src", "shared"],
    }),
    "tests/store.test.ts": `import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readTasks, changeTasks } from "../src/store.js";
import { createTask } from "../shared/tasks.js";
it("persists tasks and preserves corrupt data", async () => {
  const dir=await mkdtemp(join(tmpdir(),"cli-store-")); const file=join(dir,"tasks.json");
  try { await changeTasks(file,()=>[createTask("Ship","1","today")]); expect(await readTasks(file)).toHaveLength(1); await writeFile(file,"broken"); await expect(changeTasks(file,()=>[])).rejects.toThrow(); }
  finally { await rm(dir,{recursive:true,force:true}); }
});
`,
  };
}
