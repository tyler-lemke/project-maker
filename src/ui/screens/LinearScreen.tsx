import { Box, Text } from "ink";
import { controlsFor, focusedControl, type UiState } from "../state.js";
import { controlValue } from "../components/values.js";
import { selectLayout } from "../layout.js";
import { wrapCells } from "../text.js";

/**
 * Screen-reader rendering: one short, linear block with no borders, bars,
 * color-only cues or animation. It states the focused control, its value,
 * what changed and what is wrong, so a change is announced once.
 */
export function LinearScreen({ state }: { state: UiState }) {
  const controls = controlsFor(state.screen, state);
  const control = focusedControl(state);
  const index = controls.findIndex((c) => c.id === control?.id);
  const preview = state.preview;
  const sentences: string[] = [
    `Project Maker. ${state.screen === "review" ? "Review" : "Shape your project"}.`,
  ];
  if (control)
    sentences.push(
      `Control ${index + 1} of ${controls.length}: ${control.label}, ${
        state.editor?.control === control.id
          ? `editing, text ${state.editor.buffer || "empty"}`
          : controlValue(control, state)
      }.`,
    );
  if (state.editor?.error) sentences.push(`Problem: ${state.editor.error}`);
  sentences.push(
    preview.status === "valid"
      ? `Recommendation: ${preview.recommendation.stack.join(" and ")}, recipe ${preview.recommendation.recipe}, ${preview.recommendation.qualityTier} quality.${
          preview.qualityFloor
            ? ` Policy raised quality from ${preview.qualityFloor.requested} to ${preview.qualityFloor.effective}.`
            : ""
        }`
      : `Problem ${preview.code}: ${preview.message}${preview.stale ? " Showing the last valid result as stale." : ""}`,
  );
  if (state.notice) sentences.push(`Notice: ${state.notice}`);
  sentences.push(
    state.editor
      ? "Enter to commit, Escape to restore."
      : state.screen === "review"
        ? "Enter to generate, Escape to go back, q to cancel."
        : "Up and down to move, left and right to adjust, p to review, q to cancel.",
  );
  const width = selectLayout(state.viewport).width - 2;
  return (
    <Box flexDirection="column">
      {sentences.flatMap((sentence, i) =>
        wrapCells(sentence, width).map((line, j) => (
          <Text key={`${i}-${j}`}>{line}</Text>
        )),
      )}
    </Box>
  );
}
