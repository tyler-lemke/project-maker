import { Box, Text } from "ink";
import { formatValue } from "../../domain/profile.js";
import { topologyLabels, type Recommendation } from "../../domain/recommend.js";
import type { Layout } from "../layout.js";
import { verificationOutlook } from "../../application/evidence.js";
import { setupDisclosure } from "../../application/guidance.js";
import { clipCells } from "../text.js";
import type { UiState } from "../state.js";
import type { Palette } from "./palette.js";

function Facts({
  rec,
  layout,
  palette,
  review,
}: {
  rec: Recommendation;
  layout: Layout;
  palette: Palette;
  review: boolean;
}) {
  const reason = rec.decisions.find((d) => d.category === "topology")?.reason;
  const storage =
    rec.storage === "postgres"
      ? `PostgreSQL / ${rec.localStorage} locally`
      : rec.storage;
  if (layout.summaryLines <= 3)
    return (
      <>
        <Text bold color={palette.info} wrap="truncate-end">
          {rec.stack.join(" + ")}
        </Text>
        <Text color={palette.muted} wrap="truncate-end">
          {rec.recipe} · {rec.qualityTier}
        </Text>
        <Text wrap="truncate-end">
          <Text color={palette.muted}>Layout </Text>
          {topologyLabels[rec.topology]}
        </Text>
      </>
    );
  return (
    <>
      {!layout.compact && <Text> </Text>}
      <Text bold color={palette.info} wrap="truncate-end">
        {rec.stack.join(" + ")}
      </Text>
      <Text color={palette.muted}>{rec.recipe}</Text>
      {!layout.compact && <Text> </Text>}
      <Text wrap="truncate-end">
        <Text color={palette.muted}>Layout </Text>
        {topologyLabels[rec.topology]}
      </Text>
      <Text wrap="truncate-end">
        <Text color={palette.muted}>Storage </Text>
        {storage}
      </Text>
      <Text wrap="truncate-end">
        <Text color={palette.muted}>Host </Text>
        {rec.hosting}
      </Text>
      <Text wrap="truncate-end">
        <Text color={palette.muted}>Quality </Text>
        {rec.qualityTier}
      </Text>
      {(!layout.compact || review || layout.sideBySide) && (
        <Text color={palette.info} wrap="truncate-end">
          {rec.tooling.join(" · ")}
        </Text>
      )}
      {!layout.compact && reason && (
        <>
          <Text> </Text>
          <Text color={palette.muted}>{reason}</Text>
        </>
      )}
    </>
  );
}

export function Summary({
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
  const review = state.screen === "review";
  const preview = state.preview;
  const profile = state.draft.profile;
  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={review ? palette.accent : palette.border}
      paddingX={1}
      paddingY={layout.compact ? 0 : 1}
      flexGrow={1}
      flexShrink={1}
    >
      <Text bold color={palette.accent}>
        {review ? "READY TO CREATE" : "YOUR STARTING POINT"}
      </Text>
      {preview.status === "valid" ? (
        <>
          <Facts
            rec={preview.recommendation}
            layout={layout}
            palette={palette}
            review={review}
          />
          {preview.qualityFloor && (
            <Text color={palette.accent} wrap="truncate-end">
              Quality {preview.qualityFloor.requested} →{" "}
              {preview.qualityFloor.effective} by policy
            </Text>
          )}
          {!layout.compact &&
            (
              setupSummary ??
              (() => {
                const d = setupDisclosure(
                  state.draft,
                  preview.detail?.setup.adapter.adapter ?? "builtin",
                );
                return [d.creator, d.dependencies, d.metadata];
              })()
            ).map((line, index) => (
              <Text key={index} color={palette.muted} wrap="truncate-end">
                {line}
              </Text>
            ))}
          {review && (
            <>
              {!layout.compact && <Text> </Text>}
              <Text bold>{profile.name}/</Text>
              <Text color={palette.muted} wrap="truncate-end">
                {formatValue("dataGB", profile.dataGB)} ·{" "}
                {formatValue("users", profile.users)} ·{" "}
                {formatValue("lifetimeMonths", profile.lifetimeMonths)}
              </Text>
              {!layout.compact && (
                <>
                  <Text color={palette.muted}>
                    Source, tests, configs and architecture record.
                  </Text>
                  <Text color={palette.muted}>
                    Install dependencies with npm install.
                  </Text>
                  <Text> </Text>
                </>
              )}
              {(() => {
                const outlook = verificationOutlook(state.draft).filter(
                  (o) => o.status === "unavailable",
                );
                return outlook.length ? (
                  <Text color={palette.muted} wrap="truncate-end">
                    Not verified here: {outlook.map((o) => o.stage).join(", ")}
                  </Text>
                ) : null;
              })()}
              <Text bold color={palette.accent}>
                Enter → Generate project
              </Text>
            </>
          )}
        </>
      ) : (
        <>
          <Text color={palette.error} wrap="truncate-end">
            PROBLEM · {preview.code}
          </Text>
          <Text color={palette.error}>
            {clipCells(
              preview.message,
              Math.max(
                20,
                (layout.width - 6) * (layout.summaryLines <= 3 ? 1 : 2),
              ),
            )}
          </Text>
          {preview.fields.length > 0 && (
            <Text color={palette.muted} wrap="truncate-end">
              Check: {preview.fields.join(", ")}
            </Text>
          )}
          {preview.stale && layout.summaryLines > 3 && (
            <>
              <Text color={palette.muted}>Last valid result (stale):</Text>
              <Text color={palette.muted} wrap="truncate-end">
                {preview.stale.stack.join(" + ")} · {preview.stale.recipe}
              </Text>
            </>
          )}
        </>
      )}
      {state.notice && (
        <Text color={palette.accent} wrap="truncate-end">
          {state.notice}
        </Text>
      )}
    </Box>
  );
}
