export interface Task { id: string; title: string; completed: boolean; createdAt: string }

export function normalizeTitle(value: unknown): string {
  if (typeof value !== "string") throw new Error("Title must be text.");
  const title = value.trim();
  if (!title || title.length > 200) throw new Error("Use a title between 1 and 200 characters.");
  return title;
}

export function createTask(title: unknown, id: string, now: string): Task {
  return { id, title: normalizeTitle(title), completed: false, createdAt: now };
}

export function updateTask(task: Task, completed: unknown): Task {
  if (typeof completed !== "boolean") throw new Error("Completed must be a boolean.");
  return { ...task, completed };
}

export function parseTasks(value: unknown): Task[] {
  if (!Array.isArray(value) || value.some((t) => typeof t !== "object" || t === null ||
    typeof t.id !== "string" || typeof t.title !== "string" || typeof t.completed !== "boolean" ||
    typeof t.createdAt !== "string")) throw new Error("Saved tasks are invalid. Inspect your data before retrying.");
  return value as Task[];
}
