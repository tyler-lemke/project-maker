# TypeScript + Ink workbench plan

Date: 2026-10-04.
Status: reviewed and ready for implementation; proposed behavior has not shipped.
Release target: 0.3 workbench, subject to the acceptance gates below.
Owner: Project Maker maintainers.

## Purpose

Project Maker helps a developer choose an opinionated application stack and generate a runnable starter.
The developer supplies application type, persisted data, customers, maintenance horizon and tooling quality.
The engine selects supported architecture, storage and hosting defaults.
Official creator adapters can supply current framework scaffolding.
Frozen plans and captured artifacts make the selected combination inspectable and reproducible.

This change makes that existing engine approachable through a complete terminal workbench.
Retain TypeScript, React, Ink, Commander, Zod and npm.
Use the same application services for interactive screens, flags and library calls.
Expose current engine capabilities without inventing new framework support.
Improve operation progress, cancellation, inspection and limited retry.
Make unsupported or unverified integrations visible before execution.

The user explicitly chose TypeScript + Ink after considering a native-language rewrite.
A language migration is outside this plan.
No Rust, Go, separate daemon or embedded browser is needed.
No AI service, API key, telemetry, login or cloud account is needed.
No cloud resources are provisioned by the workbench.

## Document authority

AGENTS.md remains the repository's governing implementation instructions.
docs/PLAN.md and docs/CONTRACTS.md describe the original delivered starter behavior.
docs/ROADMAP.md describes the delivered dynamic-setup pipeline and its remaining integration gates.
docs/SETUP.md and docs/UPGRADES.md describe commands that currently exist.
docs/VALIDATION.md records executed checks and unavailable checks.

This document is normative for the proposed workbench changes.
docs/INK-WORKBENCH-CONTRACTS.md specifies interfaces and failure behavior.
docs/ink-tasks/U01.md through U12.md specify independently executable implementation tasks.
docs/INK-WORKBENCH-REVIEWS.md records actual review rounds and integrated corrections.
docs/INK-WORKBENCH-TASKS.json maps those tasks to br issues after review.

New commands shown here are proposals until their implementation tasks pass.
Historical validation is evidence for the current engine, not for the proposed UI.
Original manifests and completed task records must not be rewritten to imply otherwise.

## Current repository evidence

The project is version 0.2.0 at planning time.
package.json requires Node.js 24 or newer.
It pins Ink 6.8.0, React 19.2.3, Commander 14.0.3 and Zod 4.4.3.
TypeScript 5.9.3 is both the compiler and a runtime parser dependency.
tsconfig.json enables strict checking and checked indexed access.
Vitest verifies domain, filesystem, subprocess, CLI and Ink behavior.

src/ui/workbench.tsx is an existing React/Ink interface.
It edits a Profile, tracks field focus and switches between shape and review.
It displays four logarithmic/linear sliders, application type, name, team, architecture and hosting.
It listens for terminal resize and uses compact layouts.
It accepts a pure recommendationFor callback.
It returns only Profile or cancellation to the caller.

src/cli/main.ts imports that UI only for interactive generation.
After selection it calls planFromOptions and applyPlan.
Advanced requirements and policies enter through CLI options.
They are currently supplied to the UI as fixed preview context rather than editable state.
The final plan is resolved after the current profile-only review.
Consequently the existing review cannot show the final frozen creator, snapshot and full execution selection.

src/cli/setup-commands.ts contains option parsing and substantial application orchestration.
planFromOptions loads intent and policies, resolves or finds snapshots and builds SetupPlan.
applyPlan owns signal handlers, materialization, publication, installation and verification.
Its phase callback reports completed subprocesses.
Its setup-run record is written near the end of an operation.
That record is useful history but is not a crash-safe retry authorization.

src/cli/maintenance-commands.ts computes alternatives and lists recipes inside CLI callbacks.
Those calculations need reusable services before the UI can share them.
Its upgrade commands already call reusable functions in src/setup/upgrades.ts.
src/setup/doctor.ts already provides read-only recipe-aware diagnostics.
src/setup/cache-manager.ts already provides guarded artifact inventory and pruning.

src/domain/intent.ts owns strict requirements and feature normalization.
src/domain/policy.ts owns declarative policy composition.
src/setup/registry.ts owns supported adapters and creator ranges.
src/templates/features.ts owns supported feature composition.
The UI must consume these contracts instead of maintaining parallel capability tables.

The previous release recorded 104 passing root tests and ten original starter verification cases.
Those results were obtained on macOS.
New cross-platform terminal and interruption evidence is required by this plan.
Next.js, auth and uploads have preview integration limits.
Live PostgreSQL, upstream Expo template execution and native-device checks remain open where documented.
New terminal screens cannot promote or erase those limitations.

## Product outcome

A new user runs pmake and sees the four familiar sliders.
The recommendation changes immediately while the user edits intent.
Advanced controls describe product requirements in understandable units and choices.
Features show explicit selections and required dependencies separately.
Alternatives show concrete tradeoffs for supported choices.
Recipe detail explains creator support, prerequisites and evidence.
Version resolution occurs only after the user explicitly requests a resolved plan.
The final review shows the exact frozen setup and execution options.
Generation shows real phases, bounded readable logs and cancellation state.
The result explains what exists, what passed, what remains unverified and how to run it.
Interrupted operations have inspectable records and conservative recovery choices.
The CLI remains fully useful without an interactive terminal.

## Scope boundaries

In scope:

- Shared typed application services extracted from current CLI callbacks.
- A full editable intent and execution-settings draft.
- A reducer-driven Ink shell with stable focus and responsive layout.
- Advanced requirements and opt-in feature controls.
- Supported alternatives and a recipe/evidence inspector.
- Explicit asynchronous resolution and frozen-plan review.
- Typed phase events, bounded live logs and centralized cancellation.
- Durable local operation records at mutation boundaries.
- Inspection and explicit limited retry after completed source publication.
- Read-only diagnostics, cache inventory and artifact inspection.
- An interactive managed-upgrade review using the existing guarded engine.
- Real terminal, interruption, packaging and cross-platform acceptance.

Out of scope:

- New application languages or framework generators.
- Automatic service decomposition or invented capacity predictions.
- New auth, upload, queue, browser or native implementation work.
- Automatic promotion of discovered versions.
- Starting databases or cloud deployments from a diagnostics screen.
- Dependency installation triggered merely by navigation.
- Arbitrary shell commands, executable policy hooks or downloaded plugin code.
- Automatic continuation of an interrupted creator or incomplete destination.
- Crash-atomic multi-file publication or managed upgrades.
- Automatic reversal of an interrupted upgrade.
- Mouse-only controls, mandatory full-screen alternate buffers or a terminal emulator.
- Global credential inspection or modification of user npm configuration.
- A complete dependency-cache audit promising offline npm installation.

These boundaries keep the workbench maintainable and keep the engine's existing safety model intact.
A richer interface is valuable when its claims match actual supported mechanics.

## Technology decisions and grounding

Keep the currently pinned dependency set for the initial implementation.
Upgrade a dependency only if a documented missing capability makes it necessary.
Record that need in the implementing task and run the relevant compatibility checks.
Do not adopt an unpinned latest package solely for UI polish.

Ink supplies terminal layout, keyboard input, focus and render lifecycle.
Its versioned 6.8.0 documentation exposes useInput, useFocus, useFocusManager and render options.
It also exposes accessibility labels, screen-reader rendering and a maximum render rate.
The installed declaration files confirm those APIs locally.
Use supported APIs rather than implementing a parallel ANSI renderer.

React useReducer is sufficient for the application state machine.
Use discriminated TypeScript unions and exhaustive event handling.
Do not add a state-machine dependency unless implementation demonstrates a concrete need.
The engine has meaningful asynchronous states, but the UI does not need a general workflow platform.

Commander remains the flag and command parser.
Zod validates imported data, journals, events and operation results at runtime boundaries.
The shared services accept typed validated values rather than Commander option bags.
The CLI and UI are adapters around those services.

Real pseudo-terminal acceptance will use node-pty in test tooling only.
Its official project documents Linux, macOS and Windows support, including Windows ConPTY.
It has native build requirements and must not become a production dependency of Project Maker.
Implement U11 with a separately installed, exactly pinned terminal-test workspace.
Verify its selected release against Node 24 and the target platform during implementation.
No PTY integration test is reported passed when the addon cannot load.

Sources reviewed on 2026-10-04:

- [Ink 6.8.0 documentation](https://github.com/vadimdemedes/ink/blob/v6.8.0/readme.md).
- [Node 24 child-process API](https://nodejs.org/docs/latest-v24.x/api/child_process.html).
- [node-pty documentation](https://github.com/microsoft/node-pty).
- [Ink testing utilities](https://github.com/vadimdemedes/ink-testing-library).

These sources establish available APIs, not measured performance or completed platform validation.
The source-only reducer tests and existing stream-based Ink tests remain useful.
They do not replace PTY tests of raw mode, signals and terminal restoration.

## Architecture

Keep four responsibilities distinct.

1. Domain functions calculate valid effective intent, capabilities and alternatives.
2. Application services resolve plans and orchestrate explicitly requested operations.
3. UI reducers and components translate user actions and application events into a view.
4. CLI adapters parse flags and render existing text or JSON output.

No domain module imports Ink, React, Commander, process streams or network clients.
No UI component directly invokes npm, a creator, a filesystem publisher or an upgrade writer.
No CLI callback duplicates capability or alternative calculation.
No event observer controls operation success by throwing.
Required pre/post-mutation persistence uses separate awaited internal lifecycle gates, never a render observer.

Proposed additions:

- src/application/intent.ts: typed input loading and draft normalization.
- src/application/preview.ts: pure effective-intent and capability preview.
- src/application/alternatives.ts: deterministic viable alternatives.
- src/application/recipes.ts: capability and evidence presentation data.
- src/application/planning.ts: explicit asynchronous resolution shared by all entry points.
- src/application/execute.ts: one operation coordinator and cancellation owner.
- src/application/runs.ts: bounded operation-record inspection and limited retry.
- src/application/upgrades.ts: presentation adapter for existing upgrade functions.
- src/operations/contracts.ts: versioned events, journal records and review identity.
- src/operations/journal.ts: owned boundary records and bounded sanitized logs.
- src/ui/state.ts: pure reducer and derived navigation state.
- src/ui/controller.ts: effect ownership, subscriptions and async revision checks.
- src/ui/components/: small controls, panels and layout primitives.
- src/ui/screens/: shape, advanced, compare, recipe, resolve, review, progress and result.

Keep src/setup implementations as the authoritative mechanics.
Current public exports remain supported through wrappers where needed.
Extract orchestration in behavior-preserving increments.
Do not relocate template code merely to make the directory tree look uniform.

The event and journal layer is deliberately local and operation-scoped.
It is not a telemetry bus, daemon, scheduler or distributed task queue.
There is one mutating operation per interactive session.
Read-only inspection may run while no mutation is active.
The reducer remains serial and the engine remains independent of render speed.

## Canonical draft

The draft contains requested Profile, Requirements and explicit feature selections.
It contains adapter selection, channel, offline setting and literal-pack reference.
It contains validated catalog and ordered policy references with loaded digests.
It contains output parent, cache paths and install/verify selection.
It contains an optional verification environment file reference, never environment values.
It contains a monotonically increasing input revision.

Requested intent and effective intent remain separate.
For example, a requested quality of 25 under minimumQuality 80 displays the floor and effective rigorous tier.
Do not rewrite the user's requested number invisibly.
The frozen plan contains the effective profile and normalized features.
Saving an intent exports the requested intent with existing version 2 semantics.
Saving a setup plan exports the exact frozen effective choice with its existing plan schema.

Draft fields have display buffers for temporarily invalid text.
Editing an empty name or a partially entered concurrency value must not crash the screen.
Pure preview returns structured field problems and a valid/invalid state.
Only valid normalized inputs can request resolution.
Generated names and output paths use existing validation before any write.

Inputs loaded from files retain their path and content digest as presentation provenance.
The operation uses the loaded content already frozen into the plan.
A file change observed before final review requires an explicit reload or keeping the displayed frozen content.
It cannot silently replace the displayed policy, catalog, pack or snapshot.
No watcher scans unrelated directories or user configuration.

## Screen model

The workbench begins on Shape.
Shape keeps the four sliders visible as the main control surface.
Advanced, Compare and Recipe are subordinate views reached by labeled actions.
Setup contains creator/channel/execution choices and explicitly loaded file paths.
Resolve is an asynchronous operation view, not a second set of mutable inputs.
Review shows one immutable resolved plan and a separate immutable execution review.
Progress shows an active operation and its phase states.
Result shows completed source, installation and verification independently.
Inspect exposes a selected existing operation, artifact, cache inventory or doctor report.
Upgrade review uses the existing managed-file conflict engine.

Navigation retains a stack of view contexts and stable field IDs.
Back restores the previous focused field and scroll position when still valid.
If that field became unavailable, focus moves to the nearest enabled action in document order.
Switching application type does not silently clear incompatible requirements or explicit features.
The view explains the conflict and requires the user to edit the draft.
Implicit dependencies are derived afresh rather than stored as extra explicit selections.

## First-run flow

1. pmake or pmake new opens the workbench when stdin/stdout support a usable terminal.
2. Defaults, preset, imported intent and explicit flags initialize the draft in existing precedence order.
3. Shape edits name, application, sliders, team, topology and hosting.
4. Live preview calculates policy-effective choices locally.
5. Advanced edits optional requirements and features.
6. Compare offers up to three supported alternatives without network work.
7. Setup selects supported creator mode and execution options.
8. Resolve freezes versions and returns exact provenance and any compatibility error.
9. Review displays frozen creator/template, policies, modules, topology, storage, tooling and side effects.
10. Create starts only when its action is explicitly focused and activated.
11. Progress displays real events and permits cancellation.
12. Result prints exact follow-up commands and retained evidence/recovery paths.

The final Review follows resolution rather than preceding it.
Pressing Enter that initiated resolution cannot also initiate generation when resolution completes.
A keypress is processed once in the screen state where it was received.
The initial focus after asynchronous resolution is Back, not Create.
Returning to edit invalidates the prior execution review.

## Four sliders

Preserve the existing units and validated bounds.
Data means persisted application data in GB, including exact zero.
Customers means monthly active customers, not concurrent requests.
Lifetime means maintenance horizon in months, including the existing week-scale minimum.
Quality means tooling tier and does not remove security-critical validation.

Data, customers and lifetime retain the current logarithmic mappings.
Quality retains linear integer behavior.
Left/right, Home/End and visible values retain their documented semantics.
Every slider has a text-edit action for exact values.
Text edits commit on Enter and revert to the last committed value on Escape.
Invalid values display a nearby error and keep focus in the editor.
The slider's accessibility label includes field, physical value and valid range.

The preview lists actual tooling additions for the selected effective tier.
Policy floors explain why effective quality differs from requested quality.
Lifetime and reliability do not secretly move the quality slider.
No confidence percentage or promised capacity is displayed.

## Advanced requirements

Rendering: SPA or SSR.
Connectivity: online or local-first.
Sharing: device or shared.
Workload: interactive, read-heavy, write-heavy or batch.
Concurrency: validated integer simultaneous activity, separate from monthly customers.
Budget: minimal or flexible.
Experience: beginner or experienced operating team.
Reliability: standard or redundant intent, not an uptime SLA.

Use the existing Requirements schema as the value source.
Each row includes its current value and a short consequence description.
The user can restore one field to its catalog/schema default explicitly.
A Reset advanced action requires deliberate activation and lists what it resets.
It leaves profile sliders, loaded policies and execution settings intact.

SSR on non-web and unsupported offline sharing show existing error codes and concrete remedies.
Unsupported combinations can be explored as invalid drafts but cannot resolve or execute.
A red or disabled row is not the sole explanation; include text.
Do not synthesize unsupported local-first synchronization.
Do not silently convert static to web to satisfy a feature.

## Feature controls

Expose backend, auth, jobs and uploads from the existing feature registry.
Display explicit selections distinctly from included dependencies.
Uploads includes auth; shared static/mobile clients include a backend.
The UI explains these dependency reasons beside the feature rows.
An implicit dependency cannot be removed while its requiring selection remains.
Removing uploads may leave explicitly selected auth intact.
Removing shared intent may remove an implicit backend while preserving an explicit backend selection.

A feature conflict lists the relevant recipe/app/topology rule and a route to the controlling field.
Native auth stays unsupported.
Server feature modules stay incompatible with the current microservices recipes.
Auth/Next package groups still require a matching frozen snapshot.
Preview integrations display their preview status before resolution and in final review.
The feature control does not claim a checked checkbox proves live integration.

## Creator and execution settings

Adapter choices include Auto and current supported adapters.
An explicit adapter is validated against app, requirements and all loaded policies.
Auto follows the exact shared planning behavior, including verified-scope fallback.
SSR can require Next even when Auto would otherwise choose a bundled generator.
The pure preview distinguishes desired adapter from an as-yet unresolved verified default.
It never claims it has loaded a matching promoted snapshot before the explicit read/resolve step.

Channel choices are verified and fresh.
Verified means a matching promoted scope or current bundled source/pins.
It does not mean every combination has runtime verification.
Fresh means compatible supported stable metadata, frozen as an unverified candidate.
Cache age and metadata source remain visible.
The separate Refresh action bypasses metadata TTL deliberately and never promotes.

Offline is a network restriction for the selected operation.
It does not certify npm dependency cache completeness.
Creator/download cache and npm dependency cache are shown as different paths and purposes.
Missing cached metadata or creator material produces a recoverable resolution/setup error.
It cannot silently change the requested offline setting or channel.

Install application dependencies defaults off.
Verify defaults off and implies installation when selected.
The UI explains that creator/tool/template downloads are separate from application installation.
An explicit verification dotenv reference is validated only for opted-in live verification.
Its values are not rendered, stored in the journal or exported with artifacts.
No screen starts a database or applies a migration.

## Policies and file inputs

Policies remain declarative data and compose in existing ordered semantics.
The UI can add a path, remove a selected path and reorder loaded policies.
Each explicit load reads a bounded regular JSON file through existing validation.
No policy path is inferred from the user's home directory.
The interface shows policy ID, order, digest and winning constraints.
Constraint failures identify the conflicting policy IDs and controlling choices.
No UI preference can weaken an adapter/channel allowlist or quality minimum.

Catalog, literal pack, requirements and snapshot paths use explicit load actions.
Changing text in the path field alone does not trigger a file read on every keypress.
Press Load to parse and validate the selected file.
Reject executable hooks and unsupported capability identities through existing parsers.
Show a validation error without replacing the last successfully loaded content.
Clear is a separate explicit action.

Imported intents and presets preserve current CLI precedence.
Explicit input flags initialize the corresponding draft values; interactive edits then become the current request.
Do not reapply the original immutable flag bag after the user edits a field.
The final service receives the current full draft, not just Profile.

## Comparison

Extract the current pure comparison calculation into a typed reusable service.
Keep the maximum of three viable alternatives.
Deduplicate by effective implemented recipe plus adapter/topology identity.
Use deterministic ordering with the current recommendation first.
Apply the same requirements, features, policy and adapter/channel context to every choice.

Each choice explains topology, storage, deployment units and tooling.
It explains the consequence of thin versus modular boundaries in plain language.
It reports relevant feature support, prerequisites and current evidence limitations.
It lists cost drivers and operational responsibilities without quoting unverified prices.
It never describes an unsupported alternative as viable.
Microservices remains an explicit choice with existing ownership and operational caveats.
The comparison does not manufacture a new microservices alternative automatically.

Selecting an alternative updates the requested controlling choice in the draft.
It runs normal validation and invalidates any previous resolved plan.
It cannot bypass policy enforcement or replace a loaded literal pack silently.
If a pack no longer matches the selected recipe, display the pack conflict until explicitly cleared/replaced.
An empty comparison explains the conflicts instead of showing a blank panel.

## Recipe and evidence inspector

Use the adapter registry and feature registry as capability sources.
List implemented recipe IDs and details from shared typed recipe definitions.
Avoid the current duplicated CLI-only literal recipe list.
Show supported application types and topology variants.
Show creator identity and reviewed range, or built-in source-renderer status.
Show required Node/npm conditions and feature constraints.
Show source/template provenance and whether exact versions have been resolved.

Evidence is scoped data, not a single global badge.
Separate discovery age, compatibility, creator execution, source capture, dependency install and runtime results.
Browser, native and database stages show passed, failed, unavailable, omitted or not assessed as appropriate.
The inspector validates evidence scope before presenting it as applicable to the current intent.
An unrelated static Vite proof cannot verify auth, Next or a mobile backend.
A bundled snapshot with unverified status stays labeled bundled/unverified.

The user's current draft may not have an exact matching evidence tuple.
In that case show prospective choices and the reason matching evidence is absent.
Unknown status is not failure, success or promotion eligibility.
The screen offers inspection only; promotion remains the existing explicit catalog command.

## Resolve and final review

Resolve has a unique request ID and the input revision it represents.
It uses one AbortController supplied to all cancellable metadata/runtime work.
It cannot invoke a creator or install application dependencies.
It may perform selected metadata downloads/cache writes and read-only npm identity probes.
The UI states those effects before Resolve is activated.

A completed result is accepted only if request ID and draft revision still match.
A late result from cancelled or superseded work is discarded from active state.
Returning to edit aborts the resolver and awaits owned work teardown where needed.
No second resolver begins until the previous one has settled or been safely detached from state with all writes accounted for.
Settlement includes every owned worker/write: abort siblings after first failure, stop assigning requests and await allSettled teardown.
The current Promise.all worker structure must be corrected so an early rejection cannot leave background cache writers racing a replacement resolve.
Resolution failure leaves the draft intact and provides an inspectable error.

Successful resolution produces immutable SetupPlan plus execution review.
SetupPlan retains its existing schema and digest semantics.
Execution review freezes canonical output parent, selected install/verify/offline settings and cache references.
It identifies an optional verification-env reference without embedding secrets.
Its digest binds these operational choices to plan.id.
Changing either plan inputs or execution options invalidates Create.
If live verification selects a dotenv reference, explicitly load/hash its bounded regular bytes before Review and keep values transient.
Revalidate that identity/digest before execution mutation; changed content requires a new displayed review.
Do not read a verification dotenv file while verification is disabled.
Reject selected multiline/control-bearing verification values before Review; supported values are single-line and bounded to 8 KiB each.
Freshly read npm identity at Resolve and immediately before mutation; a process-global memo must not hide a tool upgrade during the session.
Bind commands to the operation-validated identity and require a new review after a path/version/entrypoint change.

The review displays exact creator and template versions where applicable.
It displays snapshot source, discovery timestamp and verification state.
It displays effective features and policies, quality changes and literal pack identity.
It displays destination, executable third-party creator behavior and requested installation/checks.
It shows actual source inventory only for already materialized/built-in output.
An upstream prospective plan must not invent a completed file inventory.

Save plan writes a selected new file exclusively.
Saving does not apply the plan.
The workbench uses the frozen plan it just displayed for execution.
It does not resolve again during Create.
Existing plans remain usable with the required matching generator version.
Captured older artifacts remain replayable through the existing byte-artifact contract.

## Operation events

The application coordinator emits typed semantic events.
Events include operation started, phase started, phase output, phase finished, source published, lock captured and operation finished.
Artifact export/replay and upgrade completion use their own typed boundary events and identities.
Every event carries run ID and monotonic sequence.
Relevant events carry plan ID and a fixed phase ID.
Event times are observed timestamps and durations, not estimated progress percentages.

Subprocesses keep fixed package identities, argument arrays, bounded output and no shell.
Existing onPhase callbacks remain supported for library consumers.
Add onEvent without requiring every caller to adopt the UI.
Do not emit a passed phase before the subprocess has exited successfully and required postconditions pass.
File publication emits completed source only after the manifest-last contract succeeds.
Installation emits lock capture only after lock validation and artifact capture succeed.
The runner awaits code-owned beforePhase/afterPhase gates for required boundary persistence and cancellation checks.
External onEvent/onPhase observers remain isolated presentation notifications; pipe drainage does not wait for them.

The UI receives sanitized bounded text rather than raw terminal bytes.
Decode UTF-8 incrementally and assemble bounded logical lines across chunks.
Strip terminal controls, including CSI/OSC/cursor and clipboard sequences.
Redact known credentials and explicitly provided verification secrets before any event or log persistence.
Sanitize all untrusted displayed paths, errors, imported descriptions and file previews too, preserving raw engine bytes and review digests.
Replace overlong logical lines with a truncation notice rather than publishing an unsafe partial line.
Keep the existing bounded PhaseResult output contract available.

Use a bounded log ring and a capped log file per operation.
Record a truncation count when the cap is reached.
Coalesce output rendering updates; lifecycle events remain ordered and lossless.
A slow renderer must not block subprocess pipes or exhaust memory.
Observer failures detach/report the observer and do not falsify engine results.

## Durable operation records

Each CLI mutation creates an exclusively owned operation directory under the selected cache.
Use a random run ID, not plan ID alone, because the same plan can be attempted more than once.
Persist immutable operation intent before the first external mutation.
Persist semantic boundary events in an append-only bounded journal.
Persist sanitized output in a separate capped log file.
Write the final result record only after the observed operation reaches a terminal state.
Write/fsync result.json before the final event referring to it and report a missing finished boundary as an audit gap.
Allocate attempt evidence under each run ID, rather than an artifact-derived path that collides on identical retries.
Record staging/backup allocation as typed owned-resource boundaries before dependent work can fail.

A record contains frozen plan, execution review, runtime identity and actual known output/artifact locations.
It never contains dotenv values, cookies, auth tokens or npm configuration values.
Upgrade cache audit stores only review/action/hash identities and explicit choices; raw three-way local/base/target preview text stays transient.
Project-local engine-owned backups remain recovery data and are never copied into cache history/log exports.
Credentials remain outside cache artifacts and logs.
Operation metadata paths are reserved against packs and source imports.
Cache pruning preserves operation records and unknown files.

The journal improves inspectability after a crash.
It does not make npm installation, source publication or upgrades transactional.
An incomplete journal event or absent final record means the last mutation may be uncertain.
Inspection reconciles that state with existing validated manifests, artifacts and lock/state records.
It never guesses successful publication solely from a directory's existence.

If a required journal boundary cannot be persisted before mutation, stop before that mutation.
If storage fails while a child is active, request cancellation, await shutdown and preserve known output.
Report the original operation error plus the journal persistence limitation.
Do not overwrite the immutable source completion marker to represent install failure.

## Execution and cancellation

One coordinator owns one AbortController and all registered signal listeners.
CLI signals and Ink Ctrl+C route through it.
Ink runs with exitOnCtrlC false while the application owns cancellation.
All signal listeners, event subscriptions, timers and raw-mode input listeners are released in finally.
Render unmounting is cleanup, not authorization to keep a mutating child alive.

Editing may be cancelled immediately without mutation.
Resolution cancellation preserves draft input and any already-written valid cache records.
Creator cancellation waits for child-tree shutdown and records retained staging.
Publication cancellation uses existing owned-file/empty-directory cleanup.
Install/check cancellation preserves completed source and reports incomplete installation or checks.
No automatic retry begins after cancellation.

The first Ctrl+C requests normal cancellation and shows Cancelling.
A repeated Ctrl+C requests immediate child termination where the runner supports it.
It still preserves ambiguous files and reports uncertain state if shutdown cannot be proven.
SIGTERM uses the same cooperative cancellation path.
SIGKILL and OS/power loss cannot run cleanup or guarantee terminal restoration.
The next inspection must treat an unfinished record conservatively.

Cancellation exits with the existing 130 convention.
Other existing error codes and JSON error shape remain compatible.
The result distinguishes user cancellation, timeout, subprocess failure and unavailable checks.
An unavailable runtime probe is not cancelled, failed or passed by implication.

## Progress and result screens

Show observed phase names and pending/running/passed/failed/cancelled/unavailable states.
Use elapsed time only for running work.
Do not fabricate a completion percentage based on phase count.
The selected phase's recent log tail fits a bounded viewport.
Page navigation can inspect older retained lines without changing execution.
The screen always shows a cancellation action and the currently known destination state.

After successful source publication, display Source ready independently of Install and Verification.
After failed installation, show the retained project path and exact inspect/retry choices.
After checks pass but browser/native/database checks are unavailable, list those gaps prominently.
Never label that result fully verified or ready for production.

Provide exact npm commands from the generated project's actual scripts.
Use portable argument-aware rendering for paths containing spaces.
Do not start a dev server automatically.
Allow an explicit exclusive export of the sanitized operation summary/log.
Keep result output readable in shell scrollback after the Ink application exits.

## Inspection and limited retry

Proposed runs list and runs show commands inspect bounded supported operation records.
They do not execute creators, npm, migrations or cloud actions.
The UI offers the same inspection through an Operations view.
Read-only inspection tolerates missing cache entries by reporting unavailable provenance.
Its reconciliation/eligibility is provisional and does not acquire/create a project lock, journal or host identity.
Retry repeats authoritative validation only after acquiring the common project lease.
Corrupt/truncated journals are reported as incomplete with a last validated sequence.
It does not parse arbitrary unrestricted files as executable instructions.

Limited retry is permitted only after validated source publication.
It can explicitly retry application installation and/or the current verification suite.
It cannot resume an upstream creator, publish into an existing incomplete target or apply migrations.
It uses the frozen plan, current compatible generator/runtime and existing source artifact inventory.
It rechecks source ownership, all relevant source hashes and current managed state.
Edited, linked or mismatched files block automatic retry with concrete inspect instructions.
Compare the authoritative source inventory and executable modes while excluding preserved non-source dependencies, build outputs, runtime metadata and application data.
Bind eligibility to manifest/current managed-state/lock digests; a changed managed baseline or interrupted upgrade blocks an old run's retry.

A captured valid lock uses npm ci for retry installation.
An interrupted first install without a captured lock may use npm install only when a reviewed absence of package-lock.json is still absent under the operation lock.
Any present uncaptured lock blocks automatic retry and requires inspection; the tool never deletes or adopts it silently.
That choice is disclosed as a new transitive resolution, not a byte-identical dependency replay.
Verification after retry records newly observed install/check/runtime stages.
It does not mark creator execution as newly observed merely by copying history.
Previous logs/results remain immutable and the retry has its own run ID.

Only one operation may mutate the same published target at a time, across initial installation, retry and upgrade apply.
Use an exclusive project-owned operation lock and validate its identity before removing it.
An abandoned lock is not automatically removed based on a stale timestamp.
Recorded process metadata is diagnostic, never a command or a reason to kill an unrelated PID.
If exclusive ownership cannot be established, inspection and replay to a new destination remain available.
U08 must make the stale-lock release procedure explicit and prove it cannot delete a replacement lock.
Use <project>/.project-maker/operation.lock with a bounded versioned owner record and random token.
Host-instance identity comes from a private tool-owned OS-local record outside portable source artifacts/cache export.
Explicit release requires current matching host identity, a zero-signal owner probe returning ESRCH, and unchanged lock file/token identity.
Alive/reused PID, EPERM, foreign host, missing identity or ambiguous probe means retain the lock.

Source hashes do not provide an OS-level transaction against concurrent hostile mutation.
Document that limit and refuse detected concurrent edits.
Do not promise successful rollback of lifecycle scripts or application-data side effects.
Source completion remains distinct from dependency installation and runtime health.

## Diagnostics and cache inspection

Doctor is an explicitly requested read-only probe.
Render required and optional prerequisites separately.
Show detected versions, unavailable tools and specific repair guidance.
Native tools being present does not count as native execution.
Docker being installed does not count as a live PostgreSQL test.
The screen does not install tools, sign in, start containers or open credential stores.

Cache inspection shows source artifacts, captured lock status and corrupt/missing records.
It explains that dependency-cache completeness is not assessed.
Selecting an artifact shows its bounded inventory, plan identity and available evidence.
Export uses the existing guarded exporter after a selected destination is reviewed.
Replay uses the existing exclusive publisher and gets its own operation review.
Pruning remains a separate explicit headless command in this release.
There is no automatic background pruning while editing or resolving.

## Upgrade review

Expose existing planUpgrade results in an inspectable file/action list.
Show write/remove/keep/conflict actions, hash identities and bounded three-way text previews.
Binary/large/budget-exhausted previews retain their existing inspection notes.
Manual migration blockers prevent Apply.
The UI cannot remove a blocker by changing a display flag.

Explicit keep-local selections rebuild the review through the same engine.
The replacement review gets a new digest and must be displayed before Apply.
Apply delegates to existing full precondition checks, owned backups, journal and managed state advancement.
It acquires the same project operation lock used by initial install and retry before checking/writing current preconditions.
It does not install dependencies or execute migrations.
Progress/result reports backups and completed actions after interruption.
There is no new automatic upgrade rollback or crash-atomic claim.

This task does not require closing the old upgrade live-integration bead merely to display its current guarded source engine.
It does require tests that the UI cannot bypass existing blockers or stale-review guards.
Its release evidence describes source review/apply separately from installed-app upgrade acceptance.

## Keyboard and accessibility

All actions work with a keyboard.
Tab and Shift+Tab move between enabled controls in stable order.
Arrow keys move within a slider/list or choose a value where labeled.
Home/End reach documented endpoints.
Enter activates the focused action or commits an editor.
Escape closes a local editor/modal, then returns to the previous view.
Ctrl+C cancels through the coordinator in all states.

Printable shortcuts are disabled while a text/path/numeric editor has focus.
The letter q remains printable in names and paths.
Do not activate Create, Apply or Retry from an unrelated keypress.
Help explains context-sensitive bindings.
Focus survives async updates and resizing by stable control ID.
An error places the first invalid control in view without erasing input.

Use text labels for status and focus, not color alone.
Honor NO_COLOR and TERM=dumb for plain output.
Provide a screen-reader option using Ink's supported renderer.
Avoid animation and repeated log announcements in screen-reader mode.
Test complete keyboard flows and readable labels; do not claim accessibility certification.

Mouse support is optional future polish.
The initial implementation has no mouse dependency or mouse-only affordance.
Copy/paste support must not emit terminal clipboard escape sequences automatically.
A user can export a log or copy ordinary terminal text.

## Layout

Use the current amber/cyan/muted palette with text status alternatives.
Keep the product identity compact and the selected recommendation prominent.
Wide terminals may display fields and recommendation side by side.
Narrow terminals use one panel with navigable sections.
The header and context-sensitive action/footer remain visible.

Plan target dimensions are 120x40, 80x24 and 60x24.
A terminal below 60 columns or 18 rows receives a compact size message and resize/exit guidance.
Do not force a 35-column minimum width wider than the actual terminal.
Compute display width in terminal cells, including wide Unicode and combining marks.
Use supported text wrapping/truncation and test real rendered frames.

Long stack names, paths, policy IDs and errors must not push Create or Cancel off screen.
Viewport scrolling preserves focus and clearly indicates hidden content.
Height as well as width drives layout.
Resize subscriptions update both rows and columns.
No screen accumulates indefinite Static output while an operation emits logs.

Performance targets are test budgets, not existing measurements.
Use a coalesced log render rate no faster than 10 updates per second.
Lifecycle state changes are delivered immediately to the model.
Keep pending log buffers and all historical views bounded.
U11 records actual behavior under a deliberate noisy child; no frame-rate guarantee is assumed.

## CLI compatibility

Existing commands, aliases and default flag behavior remain available.
pmake and project-maker continue to point at the same entry point.
--yes, --dry-run and --json remain headless choices.
Machine JSON stdout contains one result/error object, without Ink frames, progress text or ANSI.
Existing human progress remains on stderr for headless commands.
The UI is lazily imported only when an interactive view is selected.

Proposed additions:

- --ui auto|ink|plain for relevant interactive-capable commands.
- --screen-reader for Ink rendering.
- recipes show <recipe> with text or --json output.
- recipes browse for explicit interactive read-only browsing.
- runs list and runs show <run> with text or --json output.
- runs retry <run> --install and/or --verify for the limited validated retry contract.
- runs release-lock <run> --project <path> --yes for explicitly reviewed, provably abandoned unchanged locks.
- doctor --ui ink --plan <plan> for an explicit diagnostics view.
- upgrade plan/apply --ui ink for review/progress around existing guarded operations.

auto preserves existing default interactive behavior for new.
Existing maintenance commands keep text output by default.
plain never starts an alternate interactive prompt implementation.
new --ui plain requires --yes or --dry-run and explains those flags when absent.
ink requires a supported raw-mode terminal and rejects --json.
For new, explicit ink also rejects --yes and --dry-run with UI_MODE_CONFLICT before any effects; auto with any headless flag stays headless.
Dry-run never displays an executable Create action, regardless of terminal capability.
No TTY silently causes generation from defaults.

The JSON format for existing commands must not be reshaped just to match a screen model.
New commands use independently versioned typed results.
Optional additive run IDs may be documented without removing existing fields.
Snapshot/plan/artifact digests retain their existing exclusions and semantic meaning.
UI view preferences never participate in source artifact identity.

## Testing strategy

Use independent behavior assertions at each boundary.
Do not test only that a component contains implementation strings.
Do not replace a required live integration with a skipped fixture and report it passed.
Avoid arbitrary sleeps when waiting for screen or operation state.
Use event/prompt predicates and bounded deadlines in asynchronous tests.

Pure tests cover requested/effective intent, normalized dependencies and policy conflicts.
Reducer tests cover legal transitions, stale request IDs and invalid draft retention.
CLI tests exercise actual executable output, flags, exit statuses and JSON stream discipline.
Stream-based Ink tests cover focus, keyboard editing and layout state.
Real PTY tests cover actual raw input, resize, Ctrl+C, process shutdown and terminal cleanup.

Failure injection is limited to deterministic operation boundaries.
Use real owned temporary directories and child processes.
Test both user edits and foreign files introduced during an interrupted operation.
Assert bytes and identities are preserved where required.
Kill a disposable child process rather than claiming a mock proves process-tree termination.

Generated starter acceptance reuses the existing npm scripts and package verifier.
The new UI has a baseline built-in path that works without metadata network access.
At least one official Vite flow must run creator/install/check/build through the new coordinator.
That live flow requires network/cache availability and a separate evidence record.
Optional browser/native/database integrations retain their documented release gates.

## Required scenarios

- Fresh checkout opens Shape using npm run dev.
- Four slider edits produce the same effective recommendation as headless inputs.
- Exact data zero and quality endpoints are reachable.
- A project name containing q remains editable.
- Advanced edits survive Compare, Recipe, Back and resize.
- Uploads displays implied auth and prevents removing required dependencies alone.
- SSR/non-web and native auth conflicts block resolution with a remedy.
- Policy quality floors and adapter/channel constraints are visible and enforced.
- Choosing an alternative updates the draft and invalidates an old resolved plan.
- Imported pack mismatch is surfaced without silent removal.
- Resolving fresh performs no creator/application install and leaves the candidate unverified.
- Cancelling resolution cannot attach a late plan to a newer draft.
- Final review binds exact plan and execution settings without a second resolution.
- Enter at resolution completion cannot automatically create a project.
- Source-only generation never runs npm application installation.
- Verify selection discloses and performs opted-in installation.
- Logs containing split UTF-8, split secret patterns and terminal escapes remain safe bounded text.
- A noisy child cannot make the log view or journal unbounded.
- Ctrl+C stops owned work and leaves source status accurate.
- A crash before a complete source manifest never authorizes retry publication into that target.
- A completed source with failed installation can be inspected and explicitly retried when unchanged.
- A changed or linked source, changed lock or foreign lock blocks automatic retry.
- Repeated runs get distinct immutable history records.
- Doctor does not start Docker, databases, login or installation.
- Upgrade UI cannot bypass a migration blocker, local conflict or stale precondition.
- JSON commands emit parseable single-result stdout without terminal control sequences.
- Paths containing spaces work in generation, export, retry and printed follow-up guidance.
- 120x40, 80x24 and 60x24 frames keep required actions visible.
- Below-minimum dimensions show useful resize/exit guidance.
- Screen-reader/no-color modes preserve meaningful labels and focus behavior.
- Ordinary exit, Ctrl+C and handled errors restore terminal input/cursor state.

## Existing roadmap relationship

Closed F01/F02/F03/F04/F07/F08 supply contracts, resolver, runner, composition and publication.
Closed F14 and F20 supply requirements and policy behavior.
Their source contracts are prerequisites; their issues remain closed.
U01 extracts their orchestration without changing acceptance history.

Open F21 and F26 contain alternatives and recipe/evidence UI goals.
U05 implements their interactive/shared-service portions.
Add related links/comments to those issues rather than duplicate their entire engine roadmap.
Do not close F21 or F26 until their own complete acceptance is demonstrated.
U05 records which criteria it satisfies and which remain.

F13 remains the engine/platform diagnostic acceptance task.
U09 provides its UI and retains required/optional status semantics.
F09/F10/F11 retain cache, live verification and promotion integration gates.
U02/U08 record operations without claiming those gates passed.
F23 remains the installed-app upgrade acceptance task.
U10 exposes its current guarded source review without waiving that gate.
F27/F28 retain expanded runtime/provider/documentation acceptance.
U12 documents the actual narrower workbench evidence.

No UI task depends on completing an unrelated live auth/browser/native matrix just to render preview capabilities.
No UI task can label that preview capability verified merely to satisfy its own completion condition.
Parent epics group work and are never blocking prerequisites for their children.

## Implementation sequence

U01: shared canonical input, preview, planning and presentation services.
U02: typed operation events, coordinator cancellation and owned journal boundaries.
U03: reducer-driven Ink shell, keyboard/focus/layout primitives and compatibility modes.
U04: advanced requirements, explicit/implicit feature controls and editable settings.
U05: alternatives, recipe detail and scoped evidence views.
U06: cancellable resolution and immutable final plan/execution review.
U07: live progress, bounded logs, cancellation and accurate result presentation.
U08: operation inspection and conservative published-project retry.
U09: read-only doctor/cache/artifact views and explicit export/replay handoff.
U10: guarded managed-upgrade review/progress interface.
U11: real terminal, lifecycle/interruption and platform acceptance harness.
U12: package validation, maintained documentation and workbench release evidence.

U01 unblocks U02/U03/U05.
U02 unblocks U06/U07/U08/U10.
U03 unblocks U04/U05/U09/U10.
U04 and U05 unblock U06.
U06 unblocks U07/U09.
U07 unblocks U08.
U03-U10 unblock U11's integrated matrix.
U11 and all feature tasks unblock U12.
Each task names its exact blockers and consumers in its own document.

The first runnable development slice is U01/U02/U03/U04/U05/U06/U07 with baseline built-in generation.
Keep comparison and recipe detail bounded so U05 does not become a second generator project.
Release is gated on every U task's acceptance, not the existence of a partial shell.
Implementation agents may work on disjoint ready tasks, but this plan does not start a coding swarm.

## Completion rules

Run npm run check after behavior changes.
Run formatting against maintained source/docs, not generated user projects.
Run relevant real starter and installed-package checks.
Run U11's required local PTY matrix with actual addon/runtime evidence.
Record platform cells as passed, failed or unavailable.
Do not claim Windows/Linux support based solely on compilation or macOS tests.

The release can be marked workbench MVP complete when required baseline/terminal/package acceptance passes.
Its platform support statement is restricted to executed platform cells.
Unexecuted native/browser/database gates remain open in the existing roadmap.
Task closure includes concrete test commands, results and limitations in br.
The workbench epic closes only after all of its children satisfy their acceptance.

## Plan validation

Before bead conversion, perform at least four independent reasoning review rounds.
Ground reviewer source claims against this checkout and current primary documentation.
Integrate accepted corrections directly into normative documents/tasks.
After each round, inspect a standalone obscure task for fresh-context sufficiency.
Validate dependency graph acyclicity and that every implementation task reaches U12.
Sample at least five architectural decisions for explicit rationale.
Compare revisions to identify whether structural changes remain.

After conversion, validate exact br blocker edges against the task manifest.
Read the actual stored issue descriptions, not only markdown source copies.
Polish the task graph for clear scope, independent evidence and non-circular release gates.
Record review provenance honestly; a planning review is not a passing runtime test.
No implementation task is closed merely because this planning package exists.
