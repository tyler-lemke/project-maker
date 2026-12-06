import { randomUUID } from "node:crypto";
import { createTask, type Task } from "../shared/tasks.js";
import { openDatabase, type Row } from "./infrastructure/database.js";

export interface TaskRepository {
  list(): Promise<Task[]>;
  create(title: unknown): Promise<Task>;
  complete(id: string, completed: boolean): Promise<Task | undefined>;
  remove(id: string): Promise<boolean>;
  close(): Promise<void>;
}
// Migration 001. Keep future migrations versioned; use one migration job for production releases.
const migration001 = "CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL, completed INTEGER NOT NULL DEFAULT 0 CHECK (completed IN (0,1)), created_at TEXT NOT NULL); CREATE INDEX IF NOT EXISTS tasks_created_at ON tasks(created_at, id);";
function taskFromRow(row: Row): Task { return { id: String(row.id), title: String(row.title), completed: Number(row.completed) === 1, createdAt: String(row.created_at) }; }
export async function createRepository(path?: string): Promise<TaskRepository> {
  const db = await openDatabase("tasks", "DATABASE_URL", path);
  try { await db.exec(migration001); } catch (error) { await db.close(); throw error; }
  return {
    list: async () => (await db.query("SELECT * FROM tasks ORDER BY created_at DESC, id DESC LIMIT 100")).map(taskFromRow),
    create: async (title) => {
      const task = createTask(title, randomUUID(), new Date().toISOString());
      await db.query("INSERT INTO tasks (id, title, completed, created_at) VALUES ($1, $2, 0, $3) RETURNING id", [task.id, task.title, task.createdAt]);
      return task;
    },
    complete: async (id, completed) => { const rows = await db.query("UPDATE tasks SET completed = $1 WHERE id = $2 RETURNING *", [Number(completed), id]); return rows[0] ? taskFromRow(rows[0]) : undefined; },
    remove: async (id) => (await db.query("DELETE FROM tasks WHERE id = $1 RETURNING id", [id])).length === 1,
    close: () => db.close(),
  };
}
