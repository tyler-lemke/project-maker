export interface Palette {
  accent?: string;
  muted?: string;
  info?: string;
  error?: string;
  text?: string;
  border?: string;
}
/** Every state is also expressed in text; color only reinforces it. */
export function paletteFor(color: boolean): Palette {
  return color
    ? {
        accent: "#E4B96D",
        muted: "#82917D",
        info: "#9ED2CE",
        error: "#EBAF9E",
        text: "#EDEDDD",
        border: "#475241",
      }
    : {};
}
