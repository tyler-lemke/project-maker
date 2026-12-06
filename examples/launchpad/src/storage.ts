import { normalizeTitle, parseTasks, type Task } from "../shared/tasks.js";
async function request(path: string, options?: RequestInit): Promise<unknown> {
  const response = await fetch("/api/tasks" + path, { ...options, headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error("Request failed (" + response.status + "). Check your connection and retry.");
  return response.status === 204 ? undefined : response.json();
}
export const loadTasks = async (): Promise<Task[]> => parseTasks(await request(""));
export const addTask = async (title: string): Promise<void> => { await request("", { method: "POST", body: JSON.stringify({ title: normalizeTitle(title) }) }); };
export const completeTask = async (id: string, completed: boolean): Promise<void> => { await request("/" + encodeURIComponent(id), { method: "PATCH", body: JSON.stringify({ completed }) }); };
export const removeTask = async (id: string): Promise<void> => { await request("/" + encodeURIComponent(id), { method: "DELETE" }); };
