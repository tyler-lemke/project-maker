export {
  loadCatalog,
  parseCatalog,
  catalogDigest,
  GENERATOR_VERSION,
} from "./domain/catalog.js";
export type { Catalog } from "./domain/catalog.js";
export {
  parseProfile,
  DEFAULT_PROFILE,
  fromPosition,
  toPosition,
} from "./domain/profile.js";
export type { Profile } from "./domain/profile.js";
export { recommend } from "./domain/recommend.js";
export type { Recommendation } from "./domain/recommend.js";
export { prepareStarter, generateStarter } from "./generator/generate.js";
export { loadPack } from "./generator/pack.js";
export type { TemplatePack } from "./generator/pack.js";
export {
  parsePlan,
  parseSnapshot,
  parseArtifact,
  planDigest,
  snapshotDigest,
  artifactDigest,
} from "./setup/contracts.js";
export type {
  SetupPlan,
  VersionSnapshot,
  SourceArtifact,
  SetupEvidence,
} from "./setup/contracts.js";
export { setupPlan } from "./setup/planner.js";
export { resolveSnapshot, bundledSnapshot } from "./setup/resolver.js";
export { materialize } from "./setup/adapters.js";
export {
  captureArtifact,
  storeArtifact,
  loadArtifact,
  exportArtifact,
  publishArtifact,
} from "./setup/artifacts.js";

export {
  parseIntent,
  parseRequirements,
  analyzeIntent,
} from "./domain/intent.js";
export type { Requirements, FeatureId } from "./domain/intent.js";
export { parsePolicy, applyPolicies } from "./domain/policy.js";
export type { TeamPolicy } from "./domain/policy.js";
export { diagnose } from "./setup/doctor.js";
export { verifyProject, installProject } from "./setup/verify.js";
export { planUpgrade, applyUpgrade } from "./setup/upgrades.js";

export {
  createDraft,
  editDraft,
  effectiveIntent,
  analyzeDraft,
} from "./application/intent.js";
export type {
  IntentDraft,
  DraftSources,
  DraftEdit,
  AdapterChoice,
  Channel,
} from "./application/intent.js";
export { previewDraft, previewRecommendation } from "./application/preview.js";
export type {
  PreviewResult,
  PreviewValid,
  PreviewInvalid,
  FeatureReason,
} from "./application/preview.js";
export { planFromDraft } from "./application/planning.js";
export type { PlanSettings, PlanResult } from "./application/planning.js";
export { alternativesFor } from "./application/alternatives.js";
export type {
  Alternative,
  AlternativesResult,
  ExcludedAlternative,
} from "./application/alternatives.js";
export {
  recipeCatalog,
  describeRecipe,
  recipeIds,
} from "./application/recipes.js";
export type { RecipeDetail, RecipeId } from "./application/recipes.js";
export { describeEvidence } from "./application/evidence.js";
export type { EvidencePresentation } from "./application/evidence.js";
export { runtimeIdentity } from "./setup/runner.js";
export type { NpmIdentity } from "./setup/runner.js";
export {
  startGenerate,
  executeGenerate,
  OperationError,
} from "./application/execute.js";
export type {
  GenerateSettings,
  GenerateResult,
  ExecuteOptions,
  OperationHandle,
} from "./application/execute.js";
export {
  replayArtifact,
  exportStoredArtifact,
} from "./application/artifact-operations.js";
export { readRun, RunJournal } from "./operations/journal.js";
export type { RunRecord } from "./operations/journal.js";
export {
  operationEventSchema,
  operationIntentSchema,
  operationResultSchema,
} from "./operations/contracts.js";
export type {
  OperationEvent,
  OperationIntent,
  OperationResult,
} from "./operations/contracts.js";
export { LIMITS as OPERATION_LIMITS } from "./operations/limits.js";
export { terminalSafe, LineRing } from "./operations/sanitize.js";
