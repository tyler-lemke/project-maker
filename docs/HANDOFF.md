# Project Maker implementation handoff

Updated: 2026-10-05.
Workspace: `/Users/tyler/Documents/GitHub/project-maker`.
Active work: TypeScript + Ink workbench, epic **pm-6cc**.

**Next action: finish U11 (pm-6cc.11), then U12 (pm-6cc.12). Both are blocked only by an unreachable npm registry, not by missing work.** U01–U07 were implemented and closed on 2026-10-05 and U08, U09 and U10 on 2026-10-10; see "U01 as built" below and the evidence in [VALIDATION.md](VALIDATION.md). U11's runner, 17 scenarios and results artifact exist and 15 pass on macOS through a POSIX PTY bridge; what remains is installing and pinning node-pty in `scripts/terminal-tests/` (the registry returned `ENOTFOUND` for hours; see the U11 section of VALIDATION.md and `scripts/terminal-tests/README.md`), rerunning with it, and the two registry-dependent scenarios (`install-verify-real-npm`, `vite-creator-pipeline`). U12 needs the registry for `npm run verify:package`, the observed Vite flow and the starter matrix; its README, package-verifier and package-files changes are already made. The planning workflow is complete (four independent read-only reviews, six author bead audit/polish passes). U11, U12 and the epic remain open.

Project Maker **0.2.0** is the released baseline; the workbench (shared application services, operation coordinator and journals, the screens, run history/retry and the terminal harness) is implemented in the working tree and is a proposed **0.3** release that is not released until U11 and U12 pass. Do not restart the planning workflow.

## Start here

Read [AGENTS.md](../AGENTS.md), the existing [MVP plan](PLAN.md), the [workbench plan](INK-WORKBENCH-PLAN.md), the [workbench contracts](INK-WORKBENCH-CONTRACTS.md), and the standalone [U01 task](ink-tasks/U01.md). Inspect the modules named by the task before editing behavior.

Confirm live Beads state before claiming work; this document is a dated snapshot. From the workspace:

```sh
br --db .beads/beads.db ready --label ink-workbench --type task --json
br --db .beads/beads.db show <task-id> --json
br --db .beads/beads.db dep list <task-id> --json
br --db .beads/beads.db dep cycles
```

When the chosen task is ready and unclaimed, claim it:

```sh
br --db .beads/beads.db update <task-id> --status in_progress
```

Use `br` for every issue, comment and dependency mutation. The epic groups its children and is not a blocking prerequisite. Preserve existing issue histories.

## Sources of truth

| Document                                                                   | Purpose                                                                                   |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [AGENTS.md](../AGENTS.md)                                                  | Governing implementation instructions and filesystem guarantees.                          |
| [PLAN.md](PLAN.md), [CONTRACTS.md](CONTRACTS.md)                           | Existing starter behavior and preserved contracts.                                        |
| [ROADMAP.md](ROADMAP.md), [SETUP.md](SETUP.md), [UPGRADES.md](UPGRADES.md) | Delivered dynamic setup behavior, current commands and remaining engine gates.            |
| [INK-WORKBENCH-PLAN.md](INK-WORKBENCH-PLAN.md)                             | Reviewed product scope, architecture, navigation and release gates.                       |
| [INK-WORKBENCH-CONTRACTS.md](INK-WORKBENCH-CONTRACTS.md)                   | C01–C17 interfaces, lifecycle, failure, privacy and terminal contracts.                   |
| [ink-tasks/](ink-tasks/)                                                   | Standalone U01–U12 implementation scopes, acceptance and independent tests.               |
| [INK-WORKBENCH-TASKS.json](INK-WORKBENCH-TASKS.json)                       | Task-to-Beads mapping and dependency manifest. Query br for current completion status.    |
| [INK-WORKBENCH-REVIEWS.md](INK-WORKBENCH-REVIEWS.md)                       | Review provenance, accepted corrections and planning verification.                        |
| [VALIDATION.md](VALIDATION.md)                                             | Actual executed product checks and explicit unavailable checks; append new evidence here. |

This handoff is an entry point. The reviewed plan/contracts and standalone tasks specify behavior; do not replace them with this abbreviated summary.

## What is already implemented

The current CLI generates mobile, full-stack web, API, static and CLI starters. Its Ink UI edits the project profile: four sliders, application type, name, team size, architecture and hosting. Advanced requirements/policies exist in flags but are fixed context in that UI. The final version plan is resolved after its profile-only review.

The engine already provides supported official creator adapters, fresh/verified version resolution, frozen plans, captured source/lock artifacts, byte replay, scoped doctor, policies/features, headless comparison/recipe commands and guarded managed upgrades. Reuse those mechanics.

The project uses Node **24+**, npm, TypeScript **5.9.3**, Ink **6.8.0**, React **19.2.3**, Commander **14.0.3**, Zod **4.4.3**, strict ESM, ESLint, Prettier and Vitest. Keep the pinned stack unless a documented missing capability requires a tested dependency change. This is a workbench expansion within the existing language and engine.

## U01 as built

Typed services live in `src/application/` and are exported from `src/index.ts`; the CLI uses them. Full usage is in [SETUP.md](SETUP.md#application-services). In short:

- `intent.ts`: `IntentDraft` (requested values only), `createDraft` (defaults → preset → imported intent → explicit values), `editDraft` (immutable edit, bumps `inputRevision`, never re-reads flags), `effectiveIntent`/`analyzeDraft` (policy-effective values; shared by `recommend` and preview).
- `preview.ts`: pure `previewDraft` returning a tagged valid/invalid result with explicit-versus-implied feature reasons, policy adjustments, quality floor, viable adapters/channels and stable `fields`. `failures.ts` separates known `ProjectError`s from defects.
- `setup-choice.ts`: the one adapter/channel rule shared by preview and planning.
- `planning.ts`: `planFromDraft(draft, { cache, signal, onProgress, now, transport })` returns `{ plan, snapshot, scopeFallback }`. It reads a fresh npm/runtime identity per call and settles only after every resolver worker and cache write has finished.
- `alternatives.ts`, `recipes.ts`, `evidence.ts`: the compare/recipes data and evidence labels, plus `describeRecipe`.
- `src/cli/intent-options.ts` holds `draftFromOptions`, the only place the Commander option bag is read. `planFromOptions`, `intentInputs` and the `inputs()` callbacks were removed.
- Engine changes: `resolveSnapshot` tears down workers (`src/setup/resolver.ts`); `npmMemo` is gone and `runtimeIdentity()`/`RunnerOptions.npm` carry an operation-scoped identity (`src/setup/runner.ts`); `applyPolicies` returns structured `adjustments`; `analyzeIntent` returns `implied` features; adapter requirement checks moved to `src/setup/registry.ts`.

For the next tasks: U02/U06 should pass `runtimeIdentity().npm` as `RunnerOptions.npm` and re-validate it before execution (the plan only records `runtime`). U03/U04 should hold an `IntentDraft` in the reducer, call `editDraft` for committed edits and `previewDraft` for display, and start `planFromDraft` only from a deliberate Resolve action with a fresh `AbortController`, awaiting its settlement before starting another. `openWorkbench` still edits only a `Profile`; the interactive `new` command wraps it with a draft until U03/U04 replace it.

## U02 as built

`src/operations/` holds `contracts.ts` (strict schemaVersion 1 events, intent variants, result), `journal.ts` (`RunJournal`, `readRun`), `lock.ts` (`acquireProjectLock`, `hostInstance`), `sanitize.ts` (`LineSanitizer`, `LineRing`, `terminalSafe`, `redactDeep`), `verification-env.ts` and `limits.ts`. `src/application/execute.ts` has `startGenerate` (returns `{ runId, cancel(), done }`) and `executeGenerate`; `artifact-operations.ts` has journaled `replayArtifact`/`exportStoredArtifact`. `RunnerOptions` gained `gates` (awaited `beforePhase`/`afterPhase`/`resource`), `onEvent`, `secrets`, `forceSignal` and `npm`. Usage and limits are in [SETUP.md](SETUP.md#operation-history).

For U06/U07: subscribe with `onEvent` (bounded, isolated; `phase.output` lines are sanitized and are not in `events.ndjson`), cancel only through the handle's `cancel()`, and read results from `result`/`readRun`. U08: retry/release-lock reuse the `retry` intent variant, `acquireProjectLock` and `hostInstance`; `release-lock` and read-only eligibility are not implemented yet, and no code removes a lock. U10: apply must take the same lease and write an `upgrade` intent that is the preview-free audit projection. The coordinator does not compare the plan's recorded runtime with the current one; U06 owns the `RUNTIME_CHANGED` check using the identity recorded in `intent.json`.

## U03 as built

`src/ui/state.ts` is the single pure reducer (`createReducer({ previewFor })`, `createInitialState`, `mapKey`). State holds the committed `IntentDraft`, a `UiPreview` (valid, or invalid with the last valid one as `stale`), the screen and `history`, a stable control id and scroll offset per screen, an `editor` buffer separate from committed values, the viewport and terminal mode, a visible `notice` for rejected actions, an `operation` union (`idle`, `resolving`, `resolve-failed`, `resolved-review`, `running`, `cancelling`, `terminal-result`) and queued `effects` with unique ids. Effects (`finish`, `resolve`, `cancel-resolve`, `execute`, `cancel-execute`) are run once per id by `controller.ts` outside render and reducer; the reducer is the only producer. Only `shape` and the legacy `review` screens are rendered; add a screen by extending `controlsFor`, `ScreenId` availability (`available`) and `app.tsx`. U04 adds controls for advanced requirements and features (use `editDraft` through `commit`), U05 alternatives, U06 renders and drives the `resolve-*`/`execute-*` actions with `planFromDraft` and `startGenerate`, passing the action's `requestId` and `inputRevision` back with the result (the reducer drops late or mismatched ones). `src/ui/layout.ts` budgets rows from both dimensions (`summaryLines`, `controlRows`); extend it rather than adding fixed heights. Use `cellWidth`/`clipCells`/`wrapCells` for any untrusted or long text, and `terminalSafe` (operations) for control characters. Details are in [SETUP.md](SETUP.md#interactive-workbench).

## U04 as built

`IntentDraft` now also holds `execution` (output, cache, npm cache, explicit install, verify, verification env path) and `provenance` (path, SHA-256 and id for every loaded input; policies parallel to `policies`). `editDraft` takes execution, catalog, policies, snapshot/pack (`null` clears) and provenance edits. `effectiveExecution` derives install from verify; `generateSettingsFrom(draft)` maps a draft to `GenerateSettings`, and `new` uses it for both headless and interactive runs, so the draft, not the flags, is what runs. `guidance.ts`: `featureRows`/`toggleFeature` (explicit versus implied, locked, blocked with `correctiveHint`), `problemGuidance`, `setupDisclosure`, `executionProblem`. `inputs.ts`: `readBoundedFile`, `loadInput` (catalog, policy, requirements, pack, snapshot, databaseEnv reference), `clearInput`, `movePolicy`, `removePolicy`. In the UI, `ui/controls.ts` defines per-screen controls, editor specs (name, exact slider values, concurrency, paths) and choices (derived from the real schemas); `ui/detail.ts` produces the detail pane text (always-kept status plus explanation); the `load` effect is run by `app.tsx` through an injectable `loadInput` and its result returns as `load-done`/`load-failed`, gated by request id and draft revision. U05 should add the Compare/Recipe screens to `available`, reuse `alternativesFor` patches through `editDraft`, and `describeRecipe`/`describeEvidence` for detail text. U06 consumes `executionProblem`, `effectiveExecution` and the loaded-input provenance (it must re-read and compare digests before executing).

## U05 as built

`alternativesFor` now returns prose `explanation`, `conflicts` (a loaded pack for another recipe: selectable, never removed) and recipe-scoped `evidence`. `assessEvidence(draft, cache)` is the one place that reads a promotion record (`inspectVerified` in `setup/snapshots.ts`); it compares recipe, adapter, storage, tier, the full input scope, suite and runtime and returns `none | unreadable | not-applicable | applicable` with reasons and stage views. `verificationOutlook(draft)` and `describeRecipe().verificationLimits` use `unobservedStages` (`setup/verify.ts`), which the verifier also uses. `recipes show` is in `cli/maintenance-commands.ts`. In the UI, `compare` and `recipe` are in the default `available` list; `UiState` gained `alternatives` (recomputed on every commit), `recipeId` and `evidence` (`idle | reading | ready | error`), the `read-evidence` effect (run by `app.tsx` through an injectable `readEvidence`; its `evidence-done`/`evidence-failed` results are gated by request id and draft revision), and `normalizeFocus`, which re-seats focus whenever a list changes under it. U06 should call `assessEvidence` only on explicit action as well, show `verificationOutlook` in the final review, and treat `alt` selections as ordinary edits (they already invalidate a resolved review). U09 can reuse `inspectVerified` and `assessEvidence` for its read-only cache/evidence views.

## U06 as built

`application/review.ts`: `resolveReview(draft, { signal, onProgress, refresh })` returns a deep-frozen `ResolvedReview { plan, review, resolution }`; `ExecutionReview` (schema v1) binds `planId`, canonical target/cache paths, effective install/verify/offline, a verification-file reference (path, sha256, size, file identity; never values) and the checked npm path/version/entrypoint digest and runtime, under its own digest. `assertReviewCurrent` re-checks all of it and is called by `executeGenerate(..., { review })` before the journal exists (`REVIEW_CHANGED`, `REVIEW_INVALID`, `RUNTIME_CHANGED`, `TARGET_EXISTS`); without a review `executeGenerate` performs its own equivalent checks. `savePlan` is an exclusive write. In the UI, `UiState.resolution` is true when `WorkbenchApp` gets a `resolver`; then `navigate("review")` starts resolution (effect `resolve` carrying the draft and `refresh`), `app.tsx` runs resolutions one at a time through a queue with a per-request `AbortController`, and `resolve-done` carries the `ResolvedReview`. `Outcome.submit.resolved` is what the CLI applies. Without a resolver the old immediate review remains (used by the profile-only `Workbench` wrapper and older tests). For U07: render progress for `startGenerate` inside Ink instead of exiting first; the reviewed `ResolvedReview` is already in the outcome, so call `startGenerate(plan, generateSettingsFrom(draft), { review })` from a new `execute` effect handler, and use the existing `execute-start`/`execute-finished` reducer states. U08 can reuse `assertReviewCurrent`'s npm fingerprint for retry. The npm identity is read fresh at Resolve and before Create; nothing relies on a process-global cache.

## U07 as built

Create inside Ink: with a `resolver` and an `executor` (`WorkbenchApp`; `new` passes `startGenerate`) the reducer's `startExecution` requires the displayed, current review and emits one `execute` effect; `app.tsx` runs it, forwards structural events as `exec-event` immediately and coalesces `phase.output` into `exec-log` at most every 100 ms, ticks elapsed time each second, and settles with `execute-finished` (summaries from `application/results.ts`; failures read the journal's `result.json`). `ui/execution.ts` is the pure view: forecast phases (`plannedPhases`) start pending and change only on observed events, the log is a 256 KiB ring, and `summaryOf` produces the exportable summary; `ui/execution-detail.ts` renders statuses (source, install, verification are independent; unavailable stages are listed, never "passed"). Ctrl+C calls the handle's `cancel()` (again to force); q/Esc cannot leave a running operation. Leaving after the result returns `Outcome.executed`, which `cli/execution-output.ts` prints. Summary export (`application/export.ts`) is an exclusive 0600 write of sanitized, bounded text to a typed path. Tests: `ui-execution.test.ts`, `ui-execution-terminal.test.tsx` (use `session(..., { executor })` with the fake npm). U08 can reuse `summarizeFailure`/`readRun` and the retained-resource list; the run directory and journal are unchanged.

## U09 as built

`application/inspection.ts` wraps the existing mechanics for the UI and tests (`runDiagnostics`, `readInventory`, `inspectArtifact`, `previewArtifactFile`, `reviewArtifactOperation`, `runArtifactOperation`; `defaultInspection` bundles them as `InspectionServices`, the `inspection` prop of `WorkbenchApp`). `diagnose` and `toolProbe` take an optional `AbortSignal`. `inspectArtifact` never calls `ensureCache` (unlike `loadArtifact`) and never hashes; `readBlob` in `setup/artifacts.ts` is now exported for previews. UI: `ui/inspect.ts` holds `InspectState` (`doctor`, `inventory`, `artifact`, `preview` parts plus a `mode` of browse, reviewing, confirm, running or result and one `active` request), `inspectControls`, and pure result application; `state.ts` starts at most one `inspect` effect at a time (`startInspect`), drops results for any other request id, cancels with `cancel-inspect` on Esc or leaving the screen, and resets what no longer describes the draft (`reconcileInspect`: any edit ends diagnostics, a changed cache folder ends everything read from it). While an export or replay is writing, `busy()` blocks navigation, edits and cancel. `app.tsx` runs jobs through the injected services with a per-request `AbortController`. Detail text is `ui/inspect-detail.ts`; everything from a file, path, probe or error goes through `safe()` at that boundary. For U08: reuse `readRun`/journals for history; inspection never mutates. U11: the Inspect screen is in the default screen cycle (five `]` from Shape).

## U08 as built

`application/runs.ts` is read-only (`listRuns`, `inspectRun`; `assessProject` is the one comparison of a run with its project and is reused under the lease; `verifySourceTree` walks only captured entries). `application/retry.ts`: `reviewRetry` (no effects) returns a digest-bound `RetryReview` freezing the manifest/state/lock hashes, the source and installed artifact ids, the lock disposition, the checked npm fingerprint and the disclosures; `startRetry`/`executeRetry` take the project lease, redo `assessProject`, create the `retry` journal and run `installProject(..., fromLock)` (`npm ci` for a captured lock) and optionally `verifyProject`, writing a run-scoped `evidence.json`. `application/phase-recorder.ts` holds the lifecycle gates and sanitized output recording that were extracted from `startGenerate`; both coordinators use it. `operations/lock.ts` gained `inspectLock`, `ownerProof` and `releaseAbandonedLock`; `readRun` no longer creates the cache and `listRunIds` lists validated ids. CLI: `cli/runs-commands.ts` (`runs list|show|retry|release-lock`). UI: the Inspect screen has a history view (`inspect.history`, `run.<id>` rows, `InspectState.history/run/view`); `InspectionServices` gained `history` and `runDetail`. The interface never retries or releases a lock; it shows the comparison and the terminal commands. U10 can reuse `acquireProjectLock`, `assessProject`'s source comparison pattern and `PhaseRecorder` for upgrade apply progress. U11 should drive `runs show`/`retry` through the built CLI.

## U10 as built

`setup/upgrades.ts`: `applyUpgrade(review, cache, { signal, onProgress, lock })` now holds the project's operation lease (its own when none is passed) from before the first precondition check until the managed state advances, stops at the next action boundary when `signal` aborts (`UPGRADE_CANCELLED` inside `UPGRADE_INTERRUPTED`, whose details now carry `completed`, `backup`, `cancelled`), and reports progress; `parseUpgradePlan` validates a review and its digest. `application/upgrades.ts`: `reviewUpgrade` (engine review plus display copies: sanitized, bounded, labelled when controls were removed; baseline digests read from the cache record), `upgradeAudit` (preview-free), `startUpgrade`/`applyUpgradeOperation` (lease, `upgrade` intent with the audit, `upgrade.finished`, result with an `upgrade-backup` retained path); the CLI `upgrade apply` uses it. UI: Inspect-screen modes `upgrade`, `upgrading`, `upgraded` (`up.*` controls, `InspectState.upgrade/progress/stopRequested/upgradeOutcome`), jobs `upgrade-review` and `upgrade-apply`, the `inspect-progress` action and a `cancel-upgrade` effect (a separate stopper, so the engine's result is still delivered). `InspectionServices` gained `upgradeReview` and `upgradeApply`. U11 should drive the upgrade screen through its PTY harness, including a real stop; F23 keeps installed-app and crash acceptance.

## Task order

The stored graph has **38 internal blocker edges**, **five closed-external blocker edges**, twelve parent links and seven related links. External prerequisites were confirmed closed during planning; recheck their live state when claiming work.

| Task / Bead     | Deliverable                                                   | Blocking prerequisites                                               |
| --------------- | ------------------------------------------------------------- | -------------------------------------------------------------------- |
| U01 / pm-6cc.1  | Shared typed intent/planning/presentation services (**done**) | F01 pm-2c4.1, F14 pm-xj6.2, F20 pm-xj6.5; closed at planning handoff |
| U02 / pm-6cc.2  | Operation events, cancellation and owned journals             | U01; F03 pm-2c4.3 and F08 pm-2c4.8, closed at planning handoff       |
| U03 / pm-6cc.3  | Reducer-driven Ink shell, focus and layouts                   | U01                                                                  |
| U04 / pm-6cc.4  | Advanced requirements, features and setup inputs              | U01, U03                                                             |
| U05 / pm-6cc.5  | Alternatives, recipes and scoped evidence                     | U01, U03                                                             |
| U06 / pm-6cc.6  | Async resolution and exact frozen review                      | U02, U04, U05                                                        |
| U07 / pm-6cc.7  | Progress, logs, cancellation and results                      | U02, U06                                                             |
| U08 / pm-6cc.8  | Run inspection and conservative install/check retry           | U02, U07                                                             |
| U09 / pm-6cc.9  | Read-only doctor/cache/artifact views                         | U03, U05, U06                                                        |
| U10 / pm-6cc.10 | Guarded upgrade review/apply views                            | U02, U03, U05                                                        |
| U11 / pm-6cc.11 | Real PTY, interruption and platform acceptance                | U03–U10                                                              |
| U12 / pm-6cc.12 | Package, documentation and release evidence                   | U01–U11                                                              |

After U01, U02 and U03 can be selected according to readiness. Continue through the actual DAG. A table of independent branches is not authorization to launch coding agents; follow the session's applicable delegation instructions.

F09/F13/F21/F23/F26/F27/F28 have related links and precise planned-overlap notes. Their complete acceptance remains independent; a new UI task cannot close those older live integration gates automatically.

## Contracts to preserve during implementation

- **Maintainable boundaries:** product choices belong in the versioned catalog, mechanics in the engine, rendering in template modules, orchestration in application services and interaction in Ink. Catalogs/policies/packs are declarative and never supply executable commands.
- **Exact review:** resolve only on deliberate activation. Bind final review to the immutable plan plus execution settings; edits invalidate it. Back receives initial focus after resolution. Repeated Enter cannot skip review or launch two operations.
- **Headless behavior:** retain `--yes`, `--dry-run`, `--json`, both aliases and public exports. JSON stdout contains one result/error with no ANSI/Ink frames. Proposed explicit Ink/headless conflicts fail before effects; consult C15 for command-specific precedence.
- **Filesystem ownership:** refuse existing destinations, validate every path, publish exclusively and write the completion manifest last. Remove only owned unchanged files and empty owned directories; never recursively delete the destination or ambiguous staging.
- **Lifecycle:** use awaited internal journal boundaries independently of optional nonthrowing observers. One coordinator handles signals, child cancellation and cleanup. Wait for real child/worker closure before reporting completion; SIGKILL/power loss has no cleanup guarantee.
- **Logs and privacy:** sanitize display text and all persisted/legacy output paths. Bound complete logical lines and logs; reject selected multiline/control-bearing or oversized verification values without echo. Keep verification values transient and upgrade cache audits free of raw local/base/target previews. Exact limits and result ordering are in C06–C10.
- **Shared lease:** initial install/check, retry and upgrade mutation share the strict project-owned operation lock, including headless/library paths. Read-only inspection acquires no lease and reports provisional eligibility. Never break locks by age or terminate a recorded arbitrary PID.
- **Limited retry:** require completed unchanged source plus valid manifest/state/artifact/lock identities. Retry install/check only, never creator/publication/migration. Captured-lock retry uses `npm ci`; any present uncaptured lock blocks automatic retry. Preserve failed attempt history and write independent attempt evidence.
- **Honest results:** distinguish source, installation and verification. No slider implies measured capacity; no bundled/fresh metadata implies runtime success. Missing browser/native/database evidence remains visible. Diagnostics do not repair, provision, start services or install tools implicitly.
- **Terminal acceptance:** support the reviewed layout/focus/NO_COLOR/screen-reader modes. U11 owns a separate development-only native PTY workspace and actual terminal lifecycle checks; native test tooling never becomes a production dependency.

## Verification and completion

Run these checks when appropriate to the implemented task:

```sh
npm run check
npm run format:check
npm run verify:starters
npm run verify:package
```

`npm run check` is required after behavior changes. Use generated-starter verification for generator-affecting changes and the task's meaningful independent checks. Package verification is required for shipping changes. U11's future real PTY harness is not implemented yet; do not invent a passing terminal command/result.

Record exact executed commands, versions, platform, outcomes and unavailable checks in [VALIDATION.md](VALIDATION.md). Close a task only once its acceptance is demonstrated. Then export Beads and select the next ready task:

```sh
br --db .beads/beads.db close pm-6cc.1 --reason "Acceptance demonstrated; evidence recorded in docs/VALIDATION.md"
br --db .beads/beads.db sync --flush-only
br --db .beads/beads.db ready --label ink-workbench --type task --json
```

Substitute the actual completed task ID. Keep the manifest's implementation status consistent with real progress. U12 and the epic remain incomplete until every required child/release gate passes. A proposed 0.3 target is not an instruction to bump the version before acceptance.

After U10 the suite has 516 passing tests across 45 files; `npm run verify:package` could not complete here (network) and its earlier 0.2 record was restored, so package evidence for U01 is outstanding. Historical 0.2 evidence records 104 passing tests across 13 files, the original starter matrix, an observed cached Vite creator flow and installed-tarball checks. The planning pass verified formatting, stored issue fidelity, DAG/readiness and equality of 71 snapshotted implementation/config files; it did not rerun behavior, generated-starter or PTY acceptance. These historical results do not prove the proposed workbench works.

Live online refresh was unavailable in the restricted environment. Expo upstream template execution, Next/auth/uploads integration, browser/native/device flows, live PostgreSQL, Docker and cloud execution retain the exact limits in VALIDATION.md. Record unavailable checks as unmet evidence and continue independent ready work where possible.

## Workspace notes

This checkout has `node_modules/` and user-created `my-app/`; preserve user projects and generated examples. Formatting/check scripts are scoped to maintained repository paths. Use owned disposable directories for generation/install/process tests.

At handoff there is no `.git` directory. Do not initialize git, create commits, publish a package or deploy as part of these tasks. The execution environment has restricted network/filesystem access; reassess actual capabilities on resume. Temporary `/private/tmp` caches, review snapshots and validation directories may disappear. The durable handoff is the repository documents and `.beads/` records, not temporary files or agent memory.

To inspect the existing interface, use `npm run dev`. If dependencies must be restored, `npm ci` requires available registry access or sufficient cached packages. The existing interface is the 0.2 baseline, so absent proposed controls are expected until their tasks are implemented.

## Copyable continuation prompt

```text
Continue Project Maker in /Users/tyler/Documents/GitHub/project-maker using docs/HANDOFF.md.
The TypeScript + Ink planning workflow is complete. Implement the reviewed workbench,
starting with a live ready task (U02 pm-6cc.2 or U03 pm-6cc.3; U01 is done); do not restart planning.
Read AGENTS.md, docs/PLAN.md, the workbench plan/contracts and the selected standalone task.
Use br for claims, dependencies and evidence; follow the ready-task DAG through U12.
Preserve the existing engine, headless/library contracts, user projects and filesystem ownership.
Run required checks, record actual results and unavailable gates in docs/VALIDATION.md,
and close tasks only after acceptance. Continue useful implementation until the reviewed
workbench meets its release gates or a concrete external blocker prevents further progress.
```
