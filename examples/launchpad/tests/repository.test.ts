import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createRepository } from "../server/repository.js";
it("persists CRUD and completion across a real database reopen", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tasks-test-"));
  try {
    const path = join(dir, "tasks.db");
    let repo = await createRepository(path);
    const task = await repo.create("Ship the app");
    expect(await repo.complete(task.id, true)).toMatchObject({ completed: true });
    expect(await repo.complete("missing", true)).toBeUndefined();
    await repo.close();
    repo = await createRepository(path);
    try { expect(await repo.list()).toEqual([{ ...task, completed: true }]); expect(await repo.remove(task.id)).toBe(true); expect(await repo.remove(task.id)).toBe(false); expect(await repo.list()).toEqual([]); }
    finally { await repo.close(); }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
