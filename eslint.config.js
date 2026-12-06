import js from "@eslint/js";
import ts from "typescript-eslint";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const generatedProjects = readdirSync(import.meta.dirname, {
  withFileTypes: true,
})
  .filter(
    (entry) =>
      entry.isDirectory() &&
      !["src", "tests", "scripts", "docs", "catalog"].includes(entry.name) &&
      existsSync(join(import.meta.dirname, entry.name, "project-maker.json")),
  )
  .map((entry) => `${entry.name}/**`);

export default ts.config(
  {
    ignores: [
      "dist/**",
      "node_modules/**",
      "examples/**",
      ".verification/**",
      ".beads/**",
      ...generatedProjects,
    ],
  },
  js.configs.recommended,
  ...ts.configs.recommended,
  {
    languageOptions: {
      parserOptions: { tsconfigRootDir: import.meta.dirname },
    },
    files: ["**/*.ts", "**/*.tsx"],
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_" },
      ],
    },
  },
);
