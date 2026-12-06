import type { AlternativesResult } from "../application/alternatives.js";
import { featureRows } from "../application/guidance.js";
import { recipeIds } from "../application/recipes.js";
import { topologyLabels } from "../domain/recommend.js";
import type { DraftEdit, IntentDraft } from "../application/intent.js";
import { featureIds, requirementsSchema } from "../domain/intent.js";
import { profileSchema, type Profile } from "../domain/profile.js";
import { adapters } from "../setup/registry.js";
import { inspectControls, type InspectState } from "./inspect.js";
import {
  changeField,
  fieldKeys,
  fieldLabels,
  type FieldKey,
} from "./fields.js";

export type ScreenId =
  "shape" | "advanced" | "setup" | "compare" | "recipe" | "inspect" | "review";
export type ControlKind =
  | "text"
  | "number"
  | "path"
  | "slider"
  | "choice"
  | "toggle"
  | "action"
  | "policy"
  /** A phase in the execution list; focusing it filters the log to that phase. */
  | "phase";
export interface ControlDef {
  /** Stable across renders and edits; never an array offset. */
  id: string;
  kind: ControlKind;
  label: string;
  enabled: boolean;
}

export const requirementKeys = [
  "rendering",
  "connectivity",
  "sharing",
  "workload",
  "concurrency",
  "budget",
  "experience",
  "reliability",
] as const;
export type RequirementKey = (typeof requirementKeys)[number];
const requirementLabels: Record<RequirementKey, string> = {
  rendering: "Rendering",
  connectivity: "Connectivity",
  sharing: "Data sharing",
  workload: "Workload",
  concurrency: "Concurrent activity",
  budget: "Budget",
  experience: "Team experience",
  reliability: "Reliability",
};
const shortNames: Record<string, string> = {
  current: "Current recommendation",
  "architecture:thin": "Thin monolith",
  "architecture:modular": "Modular monolith",
};
export const inputKinds = [
  "catalog",
  "policy",
  "requirements",
  "pack",
  "snapshot",
] as const;
export type LoadKind = (typeof inputKinds)[number];
const inputLabels: Record<LoadKind, string> = {
  catalog: "Catalog file",
  policy: "Policy file",
  requirements: "Requirements file",
  pack: "Template pack",
  snapshot: "Version snapshot",
};
const shapeKinds: Record<FieldKey, ControlKind> = {
  name: "text",
  app: "choice",
  dataGB: "slider",
  users: "slider",
  lifetimeMonths: "slider",
  quality: "slider",
  teamSize: "choice",
  architecture: "choice",
  cloud: "choice",
  review: "action",
};

export function controlsFor(
  screen: ScreenId,
  state: {
    draft: IntentDraft;
    preview: { status: string };
    alternatives?: AlternativesResult;
    /** True when Create must come from an explicitly resolved, reviewed plan. */
    resolution?: boolean;
    operation?: { kind: string };
    execution?: { phases: readonly { id: string; label: string }[] };
    inspect?: InspectState;
  },
): ControlDef[] {
  const valid = state.preview.status !== "invalid";
  if (screen === "inspect" && state.inspect)
    return inspectControls(state.inspect);
  if (screen === "review" && state.resolution && state.execution) {
    const phases: ControlDef[] = [
      { id: "phase.all", kind: "phase", label: "All output", enabled: true },
      ...state.execution.phases.map((p) => ({
        id: `phase.${p.id}`,
        kind: "phase" as const,
        label: p.label,
        enabled: true,
      })),
    ];
    // Once finished the person can leave or export; while running only inspect.
    return state.operation?.kind === "terminal-result"
      ? [
          { id: "exit", kind: "action", label: "Exit", enabled: true },
          {
            id: "export.path",
            kind: "path",
            label: "Export summary to",
            enabled: true,
          },
          {
            id: "export",
            kind: "action",
            label: "  Export summary",
            enabled: true,
          },
          ...phases,
        ]
      : phases;
  }
  if (screen === "review" && state.resolution) {
    const kind = state.operation?.kind;
    if (kind === "resolving")
      return [
        {
          id: "back",
          kind: "action",
          label: "Cancel resolution",
          enabled: true,
        },
      ];
    if (kind === "resolve-failed")
      return [
        { id: "back", kind: "action", label: "Back", enabled: true },
        { id: "retry", kind: "action", label: "Resolve again", enabled: true },
      ];
    const resolved = kind === "resolved-review";
    return [
      // Back is first so it is the default focus once resolution completes.
      { id: "back", kind: "action", label: "Back", enabled: true },
      {
        id: "review.savePath",
        kind: "path",
        label: "Save plan to",
        enabled: resolved,
      },
      { id: "save", kind: "action", label: "  Save plan", enabled: resolved },
      {
        id: "refresh",
        kind: "action",
        label: "  Refresh versions",
        enabled:
          resolved && state.draft.channel === "fresh" && !state.draft.offline,
      },
      {
        id: "create",
        kind: "action",
        label: "Create project",
        enabled: resolved && valid,
      },
    ];
  }
  if (screen === "review")
    return [
      {
        id: "create",
        kind: "action",
        label: "Generate project",
        enabled: valid,
      },
      { id: "back", kind: "action", label: "Back", enabled: true },
    ];
  if (screen === "shape")
    return fieldKeys.map((id) => ({
      id,
      kind: shapeKinds[id],
      label: fieldLabels[id],
      enabled: id !== "review" || valid,
    }));
  if (screen === "compare") {
    const found = state.alternatives;
    return [
      ...(found?.alternatives ?? []).map((a, index) => ({
        id: `alt.${a.id}`,
        kind: "action" as const,
        label: `${index === 0 ? "Current: " : ""}${topologyLabels[a.recommendation.topology]}`,
        enabled: true,
      })),
      // Excluded choices are shown with their reason and can never be selected.
      ...(found?.excluded ?? []).map((e) => ({
        id: `excluded.${e.id}`,
        kind: "action" as const,
        label: `Excluded: ${shortNames[e.id]}`,
        enabled: false,
      })),
    ];
  }
  if (screen === "recipe")
    return [
      { id: "recipe.select", kind: "choice", label: "Recipe", enabled: true },
      {
        id: "recipe.read",
        kind: "action",
        label: "Read local evidence",
        enabled: true,
      },
    ];
  if (screen === "advanced")
    return [
      ...requirementKeys.map((key) => ({
        id: `req.${key}`,
        kind: (key === "concurrency" ? "number" : "choice") as ControlKind,
        label: requirementLabels[key],
        enabled: true,
      })),
      {
        id: "req.reset",
        kind: "action" as const,
        label: "Reset requirements",
        enabled: true,
      },
      ...featureIds.map((id) => ({
        id: `feature.${id}`,
        kind: "toggle" as const,
        label: `Feature: ${id}`,
        enabled: true,
      })),
    ];
  if (screen === "setup") {
    const controls: ControlDef[] = [
      { id: "adapter", kind: "choice", label: "Setup adapter", enabled: true },
      {
        id: "channel",
        kind: "choice",
        label: "Version channel",
        enabled: true,
      },
      {
        id: "offline",
        kind: "toggle",
        label: "Offline metadata",
        enabled: true,
      },
      {
        id: "install",
        kind: "toggle",
        label: "Install dependencies",
        enabled: true,
      },
      {
        id: "verify",
        kind: "toggle",
        label: "Verify (implies install)",
        enabled: true,
      },
      { id: "output", kind: "path", label: "Output folder", enabled: true },
      {
        id: "cache",
        kind: "path",
        label: "Project Maker cache",
        enabled: true,
      },
      { id: "npmCache", kind: "path", label: "npm cache", enabled: true },
      {
        id: "databaseEnv",
        kind: "path",
        label: "Verification env file",
        enabled: true,
      },
      {
        id: "databaseEnv.load",
        kind: "action",
        label: "  Check env reference",
        enabled: true,
      },
      {
        id: "databaseEnv.clear",
        kind: "action",
        label: "  Clear env reference",
        enabled: true,
      },
    ];
    for (const kind of inputKinds) {
      controls.push({
        id: `${kind}.path`,
        kind: "path",
        label: inputLabels[kind],
        enabled: true,
      });
      controls.push({
        id: `${kind}.load`,
        kind: "action",
        label: "  Load",
        enabled: true,
      });
      if (kind !== "policy")
        controls.push({
          id: `${kind}.clear`,
          kind: "action",
          label: "  Clear",
          enabled: true,
        });
      if (kind === "policy")
        for (const policy of state.draft.policies)
          controls.push({
            id: `policy:${policy.id}`,
            kind: "policy",
            label: `  Policy ${state.draft.policies.indexOf(policy) + 1}: ${policy.id}`,
            enabled: true,
          });
    }
    return controls;
  }
  return [];
}

/** Choices a control cycles through, from the real schemas and registries. */
export function choicesFor(
  id: string,
  draft: IntentDraft,
): readonly string[] | undefined {
  if (id.startsWith("req.")) {
    const key = id.slice(4) as RequirementKey;
    // Fields carry defaults, so look through the default wrapper to the enum.
    const field = requirementsSchema.shape[key];
    const schema = "unwrap" in field ? field.unwrap() : field;
    return "options" in schema
      ? (schema.options as readonly string[])
      : undefined;
  }
  if (id === "adapter")
    return [
      "auto",
      ...adapters
        .filter((a) => a.apps.includes(draft.profile.app))
        .map((a) => a.id),
    ];
  if (id === "channel") return ["verified", "fresh"];
  if (id === "recipe.select") return recipeIds;
  return undefined;
}
export function currentChoice(
  id: string,
  draft: IntentDraft,
): string | undefined {
  if (id.startsWith("req."))
    return String(draft.requirements[id.slice(4) as RequirementKey]);
  if (id === "adapter") return draft.adapter;
  if (id === "channel") return draft.channel;
  return undefined;
}
/** The draft edit for selecting a choice. */
export function chooseEdit(id: string, value: string): DraftEdit | undefined {
  if (id.startsWith("req."))
    return {
      requirements: { [id.slice(4)]: value } as DraftEdit["requirements"],
    };
  if (id === "adapter") return { adapter: value as DraftEdit["adapter"] };
  if (id === "channel") return { channel: value as DraftEdit["channel"] };
  return undefined;
}

export interface EditorSpec {
  kind: "text" | "number" | "path";
  /** The committed text the editor starts from. */
  initial: (
    draft: IntentDraft,
    paths: Partial<Record<string, string>>,
  ) => string;
  /** A user-facing message when the buffer cannot be committed. */
  validate: (buffer: string) => string | undefined;
  /** Where a valid buffer goes. Either a draft edit or an input-path change. */
  commit: (
    buffer: string,
  ) => { edit: DraftEdit } | { path: { key: string; value: string } };
  /** Characters accepted into the buffer at all. */
  accepts: (text: string) => boolean;
}
const sliderBounds: Record<
  string,
  { min: number; max: number; integer: boolean; unit: string }
> = {
  dataGB: { min: 0, max: 1_000_000, integer: false, unit: "GB" },
  users: { min: 1, max: 100_000_000, integer: true, unit: "monthly customers" },
  lifetimeMonths: { min: 0.25, max: 120, integer: false, unit: "months" },
  quality: { min: 0, max: 100, integer: true, unit: "" },
};
const NUMERIC = /^[0-9.eE+-]+$/;
const numberFrom = (buffer: string): number | undefined => {
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(buffer))
    return undefined;
  const value = Number(buffer);
  return Number.isFinite(value) ? value : undefined;
};
const MAX_PATH = 4096;
// eslint-disable-next-line no-control-regex
const PATH_CONTROLS = /[\u0000-\u001f\u007f-\u009f]/;

export function editorFor(id: string): EditorSpec | undefined {
  if (id === "name")
    return {
      kind: "text",
      initial: (draft) => draft.profile.name,
      validate: (buffer) =>
        profileSchema.shape.name.safeParse(buffer).success
          ? undefined
          : "Use 1–64 lowercase letters, numbers or hyphens, starting with a letter. Reserved names are not allowed.",
      commit: (buffer) => ({ edit: { profile: { name: buffer } } }),
      accepts: () => true,
    };
  const bounds = sliderBounds[id];
  if (bounds)
    return {
      kind: "number",
      initial: (draft) => String(draft.profile[id as keyof Profile]),
      validate: (buffer) => {
        const value = numberFrom(buffer);
        const ok =
          value !== undefined &&
          profileSchema.shape[id as "quality"].safeParse(value).success;
        return ok
          ? undefined
          : `Enter ${bounds.integer ? "a whole number" : "a number"} from ${bounds.min.toLocaleString("en")} to ${bounds.max.toLocaleString("en")}${bounds.unit ? ` ${bounds.unit}` : ""}.`;
      },
      commit: (buffer) => ({ edit: { profile: { [id]: Number(buffer) } } }),
      accepts: (text) => NUMERIC.test(text),
    };
  if (id === "req.concurrency")
    return {
      kind: "number",
      initial: (draft) => String(draft.requirements.concurrency),
      validate: (buffer) =>
        /^\d+$/.test(buffer) &&
        requirementsSchema.shape.concurrency.safeParse(Number(buffer)).success
          ? undefined
          : "Enter a whole number from 1 to 1,000,000 simultaneous activities.",
      commit: (buffer) => ({
        edit: { requirements: { concurrency: Number(buffer) } },
      }),
      accepts: (text) => /^\d+$/.test(text),
    };
  const execution = ["output", "cache", "npmCache", "databaseEnv"] as const;
  const field = execution.find((e) => e === id);
  const pathKey =
    field ??
    (id.endsWith(".path") ||
    id === "review.savePath" ||
    id === "export.path" ||
    id === "inspect.exportPath" ||
    id === "inspect.replayOutput" ||
    id === "inspect.replayName" ||
    id === "inspect.upgradeProject"
      ? id
      : undefined);
  if (pathKey)
    return {
      kind: "path",
      initial: (draft, paths) =>
        field ? (draft.execution[field] ?? "") : (paths[pathKey] ?? ""),
      validate: (buffer) =>
        buffer.length > MAX_PATH
          ? `Paths are limited to ${MAX_PATH} characters.`
          : PATH_CONTROLS.test(buffer)
            ? "A path cannot contain control characters."
            : undefined,
      commit: (buffer) =>
        field
          ? { edit: { execution: { [field]: buffer || undefined } } }
          : { path: { key: pathKey!, value: buffer } },
      accepts: () => true,
    };
  return undefined;
}

export function toggleValue(
  id: string,
  draft: IntentDraft,
): boolean | undefined {
  if (id === "offline") return draft.offline;
  if (id === "install") return draft.execution.install;
  if (id === "verify") return draft.execution.verify;
  if (id.startsWith("feature.")) {
    const row = featureRows(draft).find((r) => r.id === id.slice(8));
    return row ? row.state !== "off" : undefined;
  }
  return undefined;
}
export { changeField };
