// Runs one operation in a disposable process for crash and signal tests.
// Usage: node --import tsx run-operation.ts <config.json>
import { readFileSync } from "node:fs";
import { executeGenerate } from "../../src/application/execute.js";
import { parsePlan } from "../../src/setup/contracts.js";

const config = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as {
  plan: unknown;
  settings: Record<string, unknown>;
  killAt?: string;
  ready?: string;
};
try {
  const result = await executeGenerate(
    parsePlan(config.plan),
    config.settings,
    {
      processSignals: true,
      onEvent: (event) => {
        if (event.type === config.killAt)
          // Simulates a crash: no cleanup, no terminal record.
          process.kill(process.pid, "SIGKILL");
        if (event.type === "phase.started" && config.ready)
          process.stdout.write(`${config.ready}\n`);
      },
    },
  );
  process.stdout.write(
    JSON.stringify({ ok: true, runId: result.runId }) + "\n",
  );
} catch (error) {
  const e = error as {
    code?: string;
    exitCode?: number;
    runId?: string;
    message: string;
  };
  process.stdout.write(
    JSON.stringify({
      ok: false,
      code: e.code,
      runId: e.runId,
      message: e.message,
    }) + "\n",
  );
  process.exitCode = e.exitCode ?? 1;
}
