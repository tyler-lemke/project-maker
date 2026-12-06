// Tries to take a project's operation lock, holds it briefly and reports.
// Usage: node --import tsx lock-race.ts <project> <holdMs>
import { randomUUID } from "node:crypto";
import { acquireProjectLock } from "../../src/operations/lock.js";

const [project, hold] = process.argv.slice(2) as [string, string];
try {
  const lock = await acquireProjectLock(project, randomUUID());
  process.stdout.write(
    JSON.stringify({ ok: true, token: lock.record.token }) + "\n",
  );
  await new Promise((done) => setTimeout(done, Number(hold)));
  const released = await lock.release();
  process.stdout.write(JSON.stringify({ released: released.released }) + "\n");
} catch (error) {
  process.stdout.write(
    JSON.stringify({ ok: false, code: (error as { code?: string }).code }) +
      "\n",
  );
}
