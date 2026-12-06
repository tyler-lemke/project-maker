const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function graphemeWidth(grapheme: string): number {
  const c = grapheme.codePointAt(0) ?? 0;
  // Combining marks, variation selectors and zero-width joiners occupy no cell.
  if (
    (c >= 0x300 && c <= 0x36f) ||
    (c >= 0xfe00 && c <= 0xfe0f) ||
    c === 0x200d ||
    c === 0x200b
  )
    return 0;
  if (c < 0x20 || (c >= 0x7f && c < 0xa0)) return 0;
  const wide =
    (c >= 0x1100 && c <= 0x115f) ||
    (c >= 0x2e80 && c <= 0xa4cf) ||
    (c >= 0xac00 && c <= 0xd7a3) ||
    (c >= 0xf900 && c <= 0xfaff) ||
    (c >= 0xfe30 && c <= 0xfe6f) ||
    (c >= 0xff00 && c <= 0xff60) ||
    (c >= 0xffe0 && c <= 0xffe6) ||
    (c >= 0x1f300 && c <= 0x1faff);
  return wide ? 2 : 1;
}
/** Terminal cells a string occupies: wide characters count two, combining marks none. */
export function cellWidth(text: string): number {
  let width = 0;
  for (const { segment } of segmenter.segment(text))
    width += graphemeWidth(segment);
  return width;
}
/** Clip to at most `max` cells without splitting a grapheme, adding an ellipsis. */
export function clipCells(text: string, max: number): string {
  if (max <= 0) return "";
  if (cellWidth(text) <= max) return text;
  let out = "";
  let used = 0;
  for (const { segment } of segmenter.segment(text)) {
    const w = graphemeWidth(segment);
    if (used + w > max - 1) break;
    out += segment;
    used += w;
  }
  return `${out}…`;
}

/** Word-wrap to `width` cells; a word longer than the width is clipped. */
export function wrapCells(text: string, width: number): string[] {
  const limit = Math.max(8, width);
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const piece = clipCells(word, limit);
    const candidate = line ? `${line} ${piece}` : piece;
    if (cellWidth(candidate) <= limit) line = candidate;
    else {
      if (line) lines.push(line);
      line = piece;
    }
  }
  if (line) lines.push(line);
  return lines;
}
