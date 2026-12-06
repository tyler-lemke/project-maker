import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { loadCatalog } from "../src/domain/catalog.js";
import { parseProfile } from "../src/domain/profile.js";
import { prepareStarter } from "../src/generator/generate.js";

const execute = promisify(execFile);
it("the generated boundary gate rejects real import violations", async () => {
  const directory = await mkdtemp(join(tmpdir(), "project-maker-boundaries-"));
  try {
    const starter = prepareStarter(
      parseProfile({ app: "cli", quality: 90 }),
      await loadCatalog(),
    );
    await mkdir(join(directory, "shared"));
    await writeFile(
      join(directory, "check.mjs"),
      starter.files["scripts/check-boundaries.mjs"] ?? "",
    );
    await symlink(resolve("node_modules"), join(directory, "node_modules"));
    await writeFile(
      join(directory, "shared/value.ts"),
      "export const value = 1;\n",
    );
    const violations = [
      'import "react";',
      'export * from "../server/db.js";',
      'const fs = require("node:fs");',
      'const module = import("../shared/../../server/db.js");',
      'const dependency = "react"; import(dependency);',
    ];
    await writeFile(
      join(directory, "runner.mjs"),
      `import {writeFile} from "node:fs/promises";
await writeFile("shared/tasks.ts", 'import {value} from "./value.js"; export const twice = value * 2;');
await import("./check.mjs?clean");
const failures = [];
for (const [index, source] of ${JSON.stringify(violations)}.entries()) {
  await writeFile("shared/tasks.ts", source);
  try { await import("./check.mjs?case=" + index); failures.push(null); }
  catch (error) { failures.push(error.message); }
}
console.log(JSON.stringify(failures));
`,
    );
    const result = await execute(process.execPath, ["runner.mjs"], {
      cwd: directory,
    });
    expect(result.stdout).toContain("checked");
    const failures = JSON.parse(
      result.stdout.trim().split("\n").at(-1) ?? "[]",
    ) as unknown[];
    expect(failures).toHaveLength(violations.length);
    for (const failure of failures)
      expect(failure).toEqual(
        expect.stringMatching(/domain import|boundary violation/),
      );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 10000);
