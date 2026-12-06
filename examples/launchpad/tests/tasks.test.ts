import { describe, expect, it } from "vitest";
import { createTask, normalizeTitle, parseTasks, updateTask } from "../shared/tasks.js";

describe("task behavior", () => {
  it("creates a trimmed, incomplete task", () => {
    expect(createTask("  Ship something  ", "task-1", "2026-01-01")).toEqual({ id: "task-1", title: "Ship something", completed: false, createdAt: "2026-01-01" });
  });
  it("validates title boundaries and types", () => {
    expect(normalizeTitle("x".repeat(200))).toHaveLength(200);
    for (const title of ["", "  ", "x".repeat(201), null, 42]) expect(() => normalizeTitle(title)).toThrow();
  });
  it("changes completion without mutating the original", () => {
    const task = createTask("Build", "1", "today");
    expect(updateTask(task, true).completed).toBe(true);
    expect(task.completed).toBe(false);
    expect(() => updateTask(task, "yes")).toThrow();
  });
  it("rejects corrupt persisted data", () => {
    expect(parseTasks([])).toEqual([]);
    expect(parseTasks([createTask("Keep", "1", "today")])).toHaveLength(1);
    for (const data of [null, {}, [null], [{ id: 1 }], [{id:"a",title:42,completed:false,createdAt:"today"}], [{id:"a",title:"b",completed:"yes",createdAt:"today"}], [{id:"a",title:"b",completed:true,createdAt:42}]]) expect(() => parseTasks(data)).toThrow();
  });
});
