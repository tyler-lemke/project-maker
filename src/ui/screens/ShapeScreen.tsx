import { Box, Text } from "ink";
import { ControlList } from "../components/Controls.js";
import type { Palette } from "../components/palette.js";
import { Summary } from "../components/Summary.js";
import type { Layout } from "../layout.js";
import { controlsFor, focusedControl, type UiState } from "../state.js";

export function ShapeScreen({
  state,
  layout,
  palette,
  setupSummary,
}: {
  state: UiState;
  layout: Layout;
  palette: Palette;
  setupSummary?: readonly string[] | undefined;
}) {
  const total = controlsFor("shape", state).length;
  const index = controlsFor("shape", state).findIndex(
    (c) => c.id === focusedControl(state)?.id,
  );
  return (
    <Box
      marginTop={layout.compact ? 0 : 1}
      flexDirection={layout.sideBySide ? "row" : "column"}
      gap={1}
    >
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor={palette.border}
        paddingX={1}
        paddingY={layout.compact ? 0 : 1}
        width={
          layout.sideBySide
            ? Math.min(46, Math.floor(layout.width * 0.52))
            : undefined
        }
        flexShrink={0}
      >
        <Text bold color={palette.accent}>
          YOUR PROJECT{!layout.sideBySide ? ` · ${index + 1}/${total}` : ""}
        </Text>
        {!layout.compact && (
          <>
            <Text color={palette.muted}>
              Move a slider. Watch the stack take shape.
            </Text>
            <Text> </Text>
          </>
        )}
        <ControlList state={state} palette={palette} />
      </Box>
      <Summary
        state={state}
        layout={layout}
        palette={palette}
        setupSummary={setupSummary}
      />
    </Box>
  );
}
