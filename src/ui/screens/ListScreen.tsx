import { Box, Text } from "ink";
import { ControlList } from "../components/Controls.js";
import { DetailPane } from "../components/DetailPane.js";
import type { Palette } from "../components/palette.js";
import type { Layout } from "../layout.js";
import { controlsFor, focusedControl, type UiState } from "../state.js";

const TITLES: Record<string, { left: string; right: string; hint: string }> = {
  advanced: {
    left: "REQUIREMENTS & FEATURES",
    right: "WHY",
    hint: "Product and workload needs. Quality and reliability stay independent.",
  },
  review: {
    left: "REVIEW & CREATE",
    right: "FROZEN PLAN",
    hint: "Create applies exactly the plan shown here.",
  },
  compare: {
    left: "COMPARE CHOICES",
    right: "TRADEOFFS",
    hint: "Up to three viable choices under the same inputs. Prose only: no prices or scores.",
  },
  recipe: {
    left: "RECIPES & EVIDENCE",
    right: "SCOPE",
    hint: "What a recipe supports, and which evidence applies to this exact project.",
  },
  inspect: {
    left: "DIAGNOSE & CACHE",
    right: "FINDINGS",
    hint: "Read-only. Every check runs only when you press Enter.",
  },
  setup: {
    left: "SETUP & INPUTS",
    right: "WHAT RUNS",
    hint: "How it is created, and which local files shape it.",
  },
};
/** A scrolling list of controls with a detail pane; used by advanced and setup. */
export function ListScreen({
  state,
  layout,
  palette,
}: {
  state: UiState;
  layout: Layout;
  palette: Palette;
}) {
  const controls = controlsFor(state.screen, state);
  const index = controls.findIndex((c) => c.id === focusedControl(state)?.id);
  const titles = state.execution
    ? state.operation.kind === "terminal-result"
      ? {
          left: "FINISHED",
          right: "RESULT",
          hint: "What was observed, in order.",
        }
      : {
          left: "RUNNING",
          right: "OUTPUT",
          hint: "Observed phases; no estimates.",
        }
    : (TITLES[state.screen] ?? {
        left: state.screen.toUpperCase(),
        right: "DETAIL",
        hint: "",
      });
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
            ? Math.min(52, Math.floor(layout.width * 0.54))
            : undefined
        }
        flexShrink={0}
      >
        <Text bold color={palette.accent}>
          {titles.left}
          {!layout.sideBySide ? ` · ${index + 1}/${controls.length}` : ""}
        </Text>
        {!layout.compact && (
          <>
            <Text color={palette.muted}>{titles.hint}</Text>
            <Text> </Text>
          </>
        )}
        <ControlList state={state} palette={palette} />
      </Box>
      <DetailPane
        state={state}
        layout={layout}
        palette={palette}
        title={titles.right}
      />
    </Box>
  );
}
