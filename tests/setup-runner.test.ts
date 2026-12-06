import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { currentRuntime, runNode, sanitizeLog } from "../src/setup/runner.js";

describe("bounded executable runner", () => {
  it("executes an argument array without shell expansion and strips credential output", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "pm-runner-"));
    const result = await runNode(
      "argv",
      [
        "-e",
        "console.log(JSON.stringify(process.argv.slice(1))); console.error('token=private-value');",
        "$(touch SHOULD_NOT_EXIST)",
      ],
      cwd,
    );
    expect(result.status).toBe("passed");
    expect(result.output).toContain("$(touch SHOULD_NOT_EXIST)");
    expect(result.output).not.toContain("private-value");
    expect(
      sanitizeLog(
        "https://u:p@example.com password=abc npm_abcdefghijklmnopqrstuvwxyz",
      ),
    ).not.toContain("abc");
    expect((await currentRuntime()).npm).toMatch(/^\d+\.\d+\.\d+$/);
  });
  it("bounds a process that ignores termination, and supports cancellation", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "pm-timeout-"));
    const result = await runNode(
      "timeout",
      ["-e", "process.on('SIGTERM',()=>{});setInterval(()=>{},100);"],
      cwd,
      { timeoutMs: 150 },
    );
    expect(result.status).toBe("timeout");
    expect(result.durationMs).toBeLessThan(4000);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    expect(
      (
        await runNode("cancel", ["-e", "setInterval(()=>{},100);"], cwd, {
          signal: controller.signal,
        })
      ).status,
    ).toBe("cancelled");
  });
});
