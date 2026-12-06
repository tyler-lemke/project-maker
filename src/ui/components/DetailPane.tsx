import { Box, Text } from "ink";
import { detailLines } from "../detail.js";
import type { Layout } from "../layout.js";
import type { UiState } from "../state.js";
import { clipCells, wrapCells } from "../text.js";
import type { Palette } from "./palette.js";

/**
 * Context for the focused control plus the current result. The status lines
 * (problem, fields, fix, quality floor) are always kept; explanatory lines
 * fill whatever budget remains, so validation is never pushed out of view.
 */
export function DetailPane({
  state,
  layout,
  palette,
  title,
}: {
  state: UiState;
  layout: Layout;
  palette: Palette;
  title: string;
}) {
  const inner = Math.max(
    16,
    (layout.sideBySide ? Math.floor(layout.width * 0.46) : layout.width) - 6,
  );
  // A notice takes one of the lines the layout reserved for content.
  const budget =
    (state.notice ? -1 : 0) +
    (layout.mode === "wide"
      ? Math.max(16, Math.floor(state.viewport.rows * 0.55))
      : layout.sideBySide
        ? layout.controlRows + 2
        : layout.summaryLines);
  const { about, status, tail } = detailLines(state, budget);
  // Each status entry keeps at most two lines, so the problem, its fields and
  // the corrective edit all stay visible; explanation fills what remains.
  const statusLines = status
    .flatMap((line) => wrapCells(line, inner).slice(0, 2))
    .slice(0, Math.max(3, Math.floor(budget * 0.7)));
  const aboutLines = about.flatMap((line) => wrapCells(line, inner));
  const room = Math.max(0, budget - statusLines.length);
  // A log shows its newest lines; other text shows its first.
  const shown = tail ? aboutLines.slice(-room) : aboutLines.slice(0, room);
  if (!tail && aboutLines.length > room && shown.length)
    shown[shown.length - 1] = clipCells(
      `${shown.at(-1)!.replace(/…$/, "")}…`,
      inner,
    );
  const bad = state.preview.status === "invalid";
  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={palette.border}
      paddingX={1}
      flexGrow={1}
      flexShrink={1}
      aria-label={`${title}. ${[...shown, ...statusLines].join(" ")}`}
    >
      <Text bold color={palette.accent}>
        {title}
      </Text>
      {shown.map((line, i) => (
        <Text key={`a${i}`} color={palette.muted} wrap="truncate-end">
          {line}
        </Text>
      ))}
      {statusLines.map((line, i) => (
        <Text
          key={`s${i}`}
          color={bad ? palette.error : palette.info}
          wrap="truncate-end"
        >
          {line}
        </Text>
      ))}
      {state.notice && (
        <Text color={palette.accent} wrap="truncate-end">
          {state.notice}
        </Text>
      )}
    </Box>
  );
}
