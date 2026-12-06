import { Box, Text } from "ink";
import type { Profile } from "../../domain/profile.js";
import {
  controlsFor,
  focusedControl,
  type ControlDef,
  type UiState,
} from "../state.js";
import { selectLayout } from "../layout.js";
import type { Palette } from "./palette.js";
import { controlValue, isSlider, sliderBar } from "./values.js";

function ControlRow({
  control,
  selected,
  profile,
  state,
  palette,
}: {
  control: ControlDef;
  selected: boolean;
  profile: Profile;
  state: UiState;
  palette: Palette;
}) {
  const editing =
    state.editor?.control === control.id ? state.editor : undefined;
  const value = editing ? `${editing.buffer}▏` : controlValue(control, state);
  return (
    <Box
      flexDirection="column"
      aria-role="listitem"
      aria-state={{ selected }}
      aria-label={`${control.label}: ${value}${selected ? ", focused" : ""}`}
    >
      <Box>
        <Box flexShrink={0}>
          <Text
            color={selected ? palette.accent : palette.muted}
            wrap="truncate-end"
          >
            {selected ? "›" : " "} {control.label}
          </Text>
        </Box>
        <Box
          flexGrow={1}
          flexShrink={1}
          justifyContent="flex-end"
          marginLeft={1}
        >
          <Text
            color={selected ? palette.text : palette.muted}
            // A path keeps both ends so its marker and file name stay readable.
            wrap={control.kind === "path" ? "truncate-middle" : "truncate-end"}
          >
            {value}
          </Text>
        </Box>
      </Box>
      {selected && !editing && isSlider(control.id) && (
        <Text color={palette.accent}> {sliderBar(control.id, profile)}</Text>
      )}
      {editing?.error && (
        <Text color={palette.error} wrap="truncate-end">
          {" "}
          ! {editing.error}
        </Text>
      )}
    </Box>
  );
}

/** A scrolling window of controls; the focused one is always inside it. */
export function ControlList({
  state,
  palette,
}: {
  state: UiState;
  palette: Palette;
}) {
  const controls = controlsFor(state.screen, state);
  const layout = selectLayout(state.viewport);
  const start = state.scroll[state.screen] ?? 0;
  const visible = controls.slice(start, start + layout.controlRows);
  const focus = focusedControl(state)?.id;
  return (
    <Box flexDirection="column" aria-role="list">
      {start > 0 && <Text color={palette.muted}> ↑ {start} more</Text>}
      {visible.map((control) => (
        <ControlRow
          key={control.id}
          control={control}
          selected={control.id === focus}
          profile={state.draft.profile}
          state={state}
          palette={palette}
        />
      ))}
      {start + visible.length < controls.length && (
        <Text color={palette.muted}>
          {"  "}↓ {controls.length - start - visible.length} more
        </Text>
      )}
    </Box>
  );
}
