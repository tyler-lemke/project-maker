export interface Viewport {
  columns: number;
  rows: number;
}
export const MIN_VIEWPORT: Viewport = { columns: 60, rows: 18 };
export type LayoutMode = "size-help" | "narrow" | "standard" | "wide";
export interface Layout {
  mode: LayoutMode;
  /** Panes sit next to each other. */
  sideBySide: boolean;
  /** Decorative blank lines and long explanations are dropped. */
  compact: boolean;
  /** Control rows available to a scrolling list. */
  controlRows: number;
  /** Fact lines the summary may use; the rest of the budget is fixed chrome. */
  summaryLines: number;
  /** Width the UI may use; never more than the real terminal. */
  width: number;
}

/**
 * Responsive layout from both dimensions. Documented targets are 120x40,
 * 80x24 and 60x24; below 60 columns or 18 rows only size guidance is shown.
 */
export function selectLayout(viewport: Viewport): Layout {
  const columns = Math.max(0, Math.floor(viewport.columns));
  const rows = Math.max(0, Math.floor(viewport.rows));
  const width = Math.min(columns, 126);
  if (columns < MIN_VIEWPORT.columns || rows < MIN_VIEWPORT.rows)
    return {
      mode: "size-help",
      sideBySide: false,
      compact: true,
      controlRows: 0,
      summaryLines: 0,
      width,
    };
  if (columns >= 100 && rows >= 32)
    return {
      mode: "wide",
      sideBySide: true,
      compact: false,
      controlRows: 10,
      summaryLines: 8,
      width,
    };
  if (columns >= 78)
    // Panes side by side: header + footer + the left pane's border, title,
    // scroll markers and one slider bar or editor error.
    return {
      mode: "standard",
      sideBySide: true,
      compact: true,
      controlRows: Math.max(3, Math.min(10, rows - 9)),
      summaryLines: 6,
      width,
    };
  // Stacked panes: fixed chrome is header, footer, both borders and titles,
  // two scroll markers and the gap between panes.
  const summaryLines = rows < 22 ? 3 : 6;
  return {
    mode: "narrow",
    sideBySide: false,
    compact: true,
    controlRows: Math.max(3, Math.min(10, rows - 11 - summaryLines)),
    summaryLines,
    width,
  };
}

/** Smallest scroll offset change that keeps `index` inside the window. */
export function ensureVisible(
  scroll: number,
  index: number,
  capacity: number,
  count: number,
): number {
  if (capacity <= 0 || count <= capacity) return 0;
  const max = count - capacity;
  let next = Math.min(Math.max(0, scroll), max);
  if (index < next) next = index;
  else if (index >= next + capacity) next = index - capacity + 1;
  return Math.min(Math.max(0, next), max);
}
