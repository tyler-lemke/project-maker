import { ProjectError } from "../domain/errors.js";

export const uiModes = ["auto", "ink", "plain"] as const;
export type UiMode = (typeof uiModes)[number];
export interface TerminalFacts {
  stdinTTY: boolean;
  stdoutTTY: boolean;
  /** stdin can enter raw mode, which Ink needs for key input. */
  rawMode: boolean;
  term?: string | undefined;
}
export interface UiOptions {
  ui?: unknown;
  yes?: unknown;
  dryRun?: unknown;
  json?: unknown;
}

const HEADLESS_HINT =
  "Use --yes to generate without a terminal, or --dry-run to preview.";
/**
 * Decide how `new` runs before any file is read, planned or written.
 * Explicit Ink never combines with a headless flag, and no missing terminal
 * ever silently falls back to generating from defaults.
 */
export function resolveUiMode(
  options: UiOptions,
  terminal: TerminalFacts,
): "headless" | "interactive" {
  const requested = options.ui ?? "auto";
  if (!(uiModes as readonly unknown[]).includes(requested))
    throw new ProjectError("INVALID_UI", `Choose --ui ${uiModes.join(", ")}.`);
  const ui = requested as UiMode;
  const headless = Boolean(options.yes || options.dryRun);
  if (ui === "ink" && (headless || options.json))
    throw new ProjectError(
      "UI_MODE_CONFLICT",
      "--ui ink is interactive and cannot be combined with --yes, --dry-run or --json.",
    );
  if (ui === "plain" && !headless)
    throw new ProjectError(
      "TERMINAL_REQUIRED",
      `--ui plain does not prompt. ${HEADLESS_HINT}`,
    );
  if (headless) return "headless";
  if (options.json)
    throw new ProjectError(
      "JSON_REQUIRES_NONINTERACTIVE",
      "Use --yes to generate JSON output, or --dry-run to preview JSON.",
    );
  if (terminal.term === "dumb")
    throw new ProjectError(
      "TERMINAL_REQUIRED",
      `TERM=dumb cannot render an interactive view. ${HEADLESS_HINT}`,
    );
  if (!terminal.stdinTTY || !terminal.stdoutTTY || !terminal.rawMode)
    throw new ProjectError("TERMINAL_REQUIRED", HEADLESS_HINT);
  return "interactive";
}
