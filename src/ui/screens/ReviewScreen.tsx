import { Box, Text } from "ink";
import type { Palette } from "../components/palette.js";
import { Summary } from "../components/Summary.js";
import type { Layout } from "../layout.js";
import { controlsFor, type UiState } from "../state.js";

export function ReviewScreen({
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
  const focus = state.focus.review;
  return (
    <Box marginTop={layout.compact ? 0 : 1} flexDirection="column">
      <Summary
        state={state}
        layout={layout}
        palette={palette}
        setupSummary={setupSummary}
      />
      <Box gap={3} aria-role="toolbar">
        {controlsFor("review", state).map((control) => (
          <Text
            key={control.id}
            color={control.id === focus ? palette.accent : palette.muted}
          >
            {control.id === focus ? "›" : " "} {control.label}
          </Text>
        ))}
      </Box>
    </Box>
  );
}
