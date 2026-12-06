import { featureRows } from "../../application/guidance.js";
import {
  formatValue,
  toPosition,
  type Profile,
  type SliderKey,
} from "../../domain/profile.js";
import { phaseValue } from "../execution-detail.js";
import { sliderKeys } from "../fields.js";
import type { ControlDef, UiState } from "../state.js";

export const appNames: Record<Profile["app"], string> = {
  web: "Full-stack web",
  mobile: "Mobile · Expo",
  api: "HTTP API",
  static: "Static website",
  cli: "Command-line tool",
  extension: "Browser extension · WXT",
  desktop: "Desktop app · Tauri + Rust",
};
export function bar(position: number, size = 18): string {
  const fill = Math.round(position * size);
  return "━".repeat(fill) + "●" + "─".repeat(size - fill);
}
export const isSlider = (id: string): boolean => sliderKeys.includes(id);
export function sliderBar(id: string, profile: Profile): string {
  return bar(toPosition(id as SliderKey, profile[id as SliderKey]));
}
function inspectValue(id: string, state: UiState): string {
  const i = state.inspect;
  if (id === "inspect.diagnose")
    return i.doctor.state === "loading"
      ? "running…"
      : i.doctor.state === "ready"
        ? i.doctor.value.ready
          ? "required ready"
          : "required not ready"
        : i.doctor.state === "error"
          ? "failed"
          : "Enter →";
  if (id === "inspect.inventory")
    return i.inventory.state === "loading"
      ? "reading…"
      : i.inventory.state === "ready"
        ? `${i.inventory.value.artifacts.length} artifacts`
        : i.inventory.state === "error"
          ? "failed"
          : "Enter →";
  if (id === "inspect.history")
    return i.history.state === "loading"
      ? "reading…"
      : i.history.state === "ready"
        ? `${i.history.value.runs.length} runs`
        : i.history.state === "error"
          ? "failed"
          : "Enter →";
  if (id.startsWith("run.")) {
    const row =
      i.history.state === "ready"
        ? i.history.value.runs.find((r) => `run.${r.runId}` === id)
        : undefined;
    return row ? `${row.declared.source} / ${row.declared.install}` : "";
  }
  if (id.startsWith("artifact.")) {
    const row =
      i.inventory.state === "ready"
        ? i.inventory.value.artifacts.find((a) => `artifact.${a.id}` === id)
        : undefined;
    return row ? (row.lockCaptured ? "lock" : "source only") : "";
  }
  if (id.startsWith("file.")) {
    const file =
      i.artifact.state === "ready"
        ? i.artifact.value.files[Number(id.slice(5))]
        : undefined;
    return file ? `${file.bytes} B${file.executable ? " x" : ""}` : "";
  }
  if (id === "inspect.upgradeProject") return state.inputPaths[id] ?? "(none)";
  if (id.startsWith("up.file.")) {
    const review = i.upgrade?.review;
    const row =
      review?.state === "ready"
        ? review.value.rows.find((r) => `up.file.${r.path}` === id)
        : undefined;
    return row ? (row.explicitKeep ? "kept (yours)" : row.action) : "";
  }
  if (id === "up.apply")
    return i.upgrade?.review.state === "ready" &&
      i.upgrade.review.value.canApply
      ? "Enter →"
      : "unavailable";
  if (id === "inspect.exportPath" || id === "inspect.replayOutput")
    return state.inputPaths[id] ?? "(none)";
  if (id === "inspect.replayName")
    return state.inputPaths[id] ?? "(captured name)";
  return "Enter →";
}
const onOff = (value: boolean): string => (value ? "on" : "off");
/** The value text shown beside a control; always plain text, never color-only. */
export function controlValue(control: ControlDef, state: UiState): string {
  const { id } = control;
  const { draft } = state;
  const profile = draft.profile;
  if (isSlider(id))
    return formatValue(id as SliderKey, profile[id as SliderKey]);
  if (id === "app") return appNames[profile.app];
  if (id === "review" || id === "create") return "Enter →";
  if (id === "back") return "Esc";
  if (id === "teamSize") return `${profile.teamSize} people`;
  if (id === "name") return profile.name || "type a name";
  if (id === "phase.all")
    return `${state.execution?.log.lines.length ?? 0} lines`;
  if (id.startsWith("phase.")) {
    const row = state.execution?.phases.find((p) => `phase.${p.id}` === id);
    return row ? phaseValue(row, state.execution!.now) : "";
  }
  if (id === "exit") return "Enter →";
  if (
    id.startsWith("inspect.") ||
    id.startsWith("artifact.") ||
    id.startsWith("up.") ||
    id.startsWith("file.")
  )
    return inspectValue(id, state);
  if (id === "export.path") return state.inputPaths["export.path"] ?? "(none)";
  if (id.startsWith("alt.")) {
    const alt = state.alternatives.alternatives.find(
      (a) => `alt.${a.id}` === id,
    );
    return alt ? `${alt.recommendation.recipe} · ${alt.adapter}` : "";
  }
  if (id.startsWith("excluded."))
    return (
      state.alternatives.excluded.find((e) => `excluded.${e.id}` === id)
        ?.code ?? ""
    );
  if (id === "req.reset") return "Enter →";
  if (id.startsWith("req."))
    return String(
      draft.requirements[id.slice(4) as keyof typeof draft.requirements],
    );
  if (id.startsWith("feature.")) {
    const row = featureRows(draft).find((r) => r.id === id.slice(8));
    if (!row) return "";
    return row.state === "explicit"
      ? `[x] selected${row.locked ? " (locked)" : ""}`
      : row.state === "implied"
        ? "[~] implied"
        : row.blocked
          ? "[ ] unsupported"
          : "[ ] off";
  }
  if (id === "review.savePath")
    return state.inputPaths["review.savePath"] ?? "(none)";
  if (id === "recipe.select")
    return (
      state.recipeId ??
      (state.preview.status === "valid"
        ? state.preview.recommendation.recipe
        : "")
    );
  if (id === "recipe.read")
    return state.evidence.state === "reading"
      ? "reading…"
      : state.evidence.state === "ready"
        ? state.evidence.assessment.status
        : state.evidence.state === "error"
          ? "failed"
          : "Enter →";
  if (control.kind === "action") return "Enter →";
  if (id === "adapter") {
    const effective =
      state.preview.status === "valid" && state.preview.detail
        ? state.preview.detail.setup.adapter.adapter
        : undefined;
    return draft.adapter === "auto" && effective
      ? `auto → ${effective}`
      : draft.adapter;
  }
  if (id === "channel") return draft.channel;
  if (id === "offline") return onOff(draft.offline);
  if (id === "install")
    return draft.execution.verify && !draft.execution.install
      ? "on (implied by verify)"
      : onOff(draft.execution.install);
  if (id === "verify") return onOff(draft.execution.verify);
  if (id === "output") return draft.execution.output ?? "(current folder)";
  if (id === "cache") return draft.execution.cache ?? "(default)";
  if (id === "npmCache") return draft.execution.npmCache ?? "(default)";
  if (id === "databaseEnv")
    return `${draft.provenance.verificationEnv ? "✓ checked " : ""}${draft.execution.databaseEnv ?? "(none)"}`;
  if (id.endsWith(".path")) {
    const kind = id.split(".")[0] as
      "catalog" | "requirements" | "pack" | "snapshot" | "policy";
    const typed = state.inputPaths[id] ?? "(none)";
    const loaded = kind === "policy" ? false : Boolean(draft.provenance[kind]);
    return `${loaded ? "✓ loaded " : ""}${typed}`;
  }
  if (id.startsWith("policy:")) {
    const index = draft.policies.findIndex((p) => `policy:${p.id}` === id);
    return `${index + 1} of ${draft.policies.length}`;
  }
  return "";
}
