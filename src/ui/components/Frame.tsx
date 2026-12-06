import { Box, Text } from "ink";
import type { ReactNode } from "react";
import type { Layout, Viewport } from "../layout.js";
import { MIN_VIEWPORT } from "../layout.js";
import { focusedControl, type UiState } from "../state.js";
import type { Palette } from "./palette.js";

const titles: Record<UiState["screen"], string> = {
  shape: "01 / SHAPE",
  advanced: "ADVANCED",
  setup: "SETUP",
  compare: "COMPARE",
  recipe: "RECIPE",
  inspect: "INSPECT",
  review: "02 / REVIEW",
};
export function Header({
  state,
  palette,
}: {
  state: UiState;
  palette: Palette;
}) {
  return (
    <Box justifyContent="space-between">
      <Text bold color={palette.accent}>
        ◈ PROJECT MAKER
      </Text>
      <Text color={palette.muted}>{titles[state.screen]}</Text>
    </Box>
  );
}

/** Pick the longest hint that fits the real width, so cancel stays visible. */
export function Footer({
  state,
  layout,
  palette,
}: {
  state: UiState;
  layout: Layout;
  palette: Palette;
}) {
  const room = Math.max(10, layout.width - 4);
  const kind = focusedControl(state)?.kind;
  const screens = state.available.length > 1 ? " · [ ] screens" : "";
  const options: string[] = state.editor
    ? [
        "Enter commit · Esc restore · Ctrl+U clear · Tab next",
        "Enter commit · Esc restore · Ctrl+U clear",
        "Enter ok · Esc undo",
      ]
    : state.screen === "review" && state.execution
      ? state.operation.kind === "terminal-result"
        ? [
            "Enter select · ↑↓ move · PgUp/PgDn log · Esc/q exit",
            "Enter select · PgUp/PgDn log · q exit",
            "Enter select · q exit",
          ]
        : [
            "Ctrl+C cancels · ↑↓ phase · PgUp/PgDn scroll · f follow",
            "Ctrl+C cancels · ↑↓ phase · PgUp/PgDn",
            "Ctrl+C cancels",
          ]
      : state.screen === "review" && state.resolution
        ? state.operation.kind === "resolving"
          ? ["Esc cancels resolution · q cancels", "Esc cancel", "Esc cancel"]
          : [
              "↑↓ select · Enter activate · Esc back · q cancel",
              "Enter activate · Esc back · q cancel",
              "Enter go · Esc back",
            ]
        : state.screen === "review"
          ? [
              "Enter generate · Esc back · q cancel",
              "Enter generate · Esc back · q quit",
              "Enter go · Esc back",
            ]
          : state.screen === "inspect"
            ? [
                `↑↓ select · Enter read/review · Esc cancel/back${screens} · q quit`,
                "Enter read · Esc back · q quit",
                "Enter · Esc · q",
              ]
            : state.screen === "compare"
              ? [
                  `↑↓ select · Enter choose · p review${screens} · q cancel`,
                  "Enter choose · p review · q cancel",
                  "Enter choose · q quit",
                ]
              : state.screen === "recipe"
                ? [
                    `↑↓ select · ←→ recipe · Enter read evidence · p review${screens} · q cancel`,
                    "←→ recipe · Enter read · q cancel",
                    "←→ recipe · q quit",
                  ]
                : kind === "toggle"
                  ? [
                      `↑↓ select · Space/Enter toggle · p review${screens} · q cancel`,
                      "Space toggle · p review · q cancel",
                      "Space toggle · q quit",
                    ]
                  : kind === "slider"
                    ? [
                        `↑↓ select · ←→ adjust · type digits for an exact value · p review${screens} · q cancel`,
                        "←→ adjust · digits exact · p review · q cancel",
                        "←→ adjust · p review · q quit",
                      ]
                    : kind === "policy"
                      ? [
                          `↑↓ select · ←→ reorder · x remove · p review${screens} · q cancel`,
                          "←→ reorder · x remove · q cancel",
                          "←→ reorder · q quit",
                        ]
                      : [
                          `↑↓/Tab select · ←→ adjust · Home/End · p review${screens} · q cancel`,
                          "Tab select · ←→ adjust · p review · q cancel",
                          "←→ adjust · p review · q quit",
                        ];
  const text = options.find((o) => o.length <= room) ?? options.at(-1)!;
  return (
    <Text color={palette.muted} wrap="truncate-end">
      {text}
    </Text>
  );
}

export function SizeHelp({
  viewport,
  palette,
}: {
  viewport: Viewport;
  palette: Palette;
}) {
  return (
    <Box flexDirection="column" aria-role="list">
      <Text bold color={palette.accent}>
        ◈ PROJECT MAKER
      </Text>
      <Text>
        Terminal too small: {viewport.columns}×{viewport.rows}.
      </Text>
      <Text>
        Needs at least {MIN_VIEWPORT.columns}×{MIN_VIEWPORT.rows}. Resize to
        continue.
      </Text>
      <Text color={palette.muted}>
        Your choices are kept. Esc or q to exit.
      </Text>
    </Box>
  );
}

export function Page({
  layout,
  children,
}: {
  layout: Layout;
  children: ReactNode;
}) {
  return (
    <Box flexDirection="column" paddingX={1} width={layout.width}>
      {children}
    </Box>
  );
}
