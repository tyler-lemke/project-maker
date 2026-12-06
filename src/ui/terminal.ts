export interface TerminalMode {
  /** False when colors must not be emitted. Meaning is always also in text. */
  color: boolean;
  /** Linear, spinner-free rendering for assistive technology. */
  screenReader: boolean;
}
export interface TerminalInputs {
  env: Record<string, string | undefined>;
  /** stdout.hasColors?.(), when the stream can report it. */
  hasColors?: boolean | undefined;
  screenReader?: boolean | undefined;
}
/**
 * Pure terminal capability decision. NO_COLOR (any non-empty value) and a
 * stream that reports no color disable color; TERM=dumb has no color either.
 * It never reads process state itself, so tests can supply every input.
 */
export function detectTerminal(input: TerminalInputs): TerminalMode {
  const { env } = input;
  const noColor = (env.NO_COLOR ?? "") !== "";
  const dumb = env.TERM === "dumb";
  return {
    color: !noColor && !dumb && input.hasColors !== false,
    screenReader:
      input.screenReader === true || env.INK_SCREEN_READER === "true",
  };
}
