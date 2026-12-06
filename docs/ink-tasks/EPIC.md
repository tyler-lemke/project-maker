# TypeScript + Ink workbench release

Status: reviewed plan; implementation has not started.

Deliver a complete maintainable terminal interface over the existing Project Maker engine.
Retain four sliders, editable full intent, explainable alternatives and swappable supported suggestions.
Add explicit resolution/frozen review, observed progress/cancellation, bounded logs and conservative recovery.
Keep headless JSON/flag/library behavior and source ownership guarantees intact.

This epic groups U01-U12 and is not a blocking dependency of its children.
It remains open until every child meets its own actual implementation acceptance.
Preview integrations and existing live runtime gates remain explicit and independent.

## Implementation sequence

- U01: Extract shared typed intent, planning and presentation services
- U02: Add typed operation events, centralized cancellation and owned journals
- U03: Build the reducer-driven Ink shell with stable focus and responsive modes
- U04: Expose advanced requirements, feature dependencies and editable setup inputs
- U05: Add selectable alternatives and scoped recipe/evidence detail
- U06: Resolve asynchronously and review the exact frozen plan before creation
- U07: Show observed execution progress, safe logs, cancellation and accurate results
- U08: Inspect operation history and conservatively retry completed projects
- U09: Add read-only diagnostics, cache and artifact inspection views
- U10: Expose guarded managed-upgrade reviews and apply progress in Ink
- U11: Verify real terminal behavior, interruption and platform boundaries
- U12: Package and document the completed workbench with honest release evidence

## Completion

All child tasks pass required local checks, real terminal acceptance, installed-package verification and baseline/official Vite coordinator flows.
Documentation states actual platform support and unexecuted browser/native/database evidence.
No code is implemented by merely creating the plan or this epic.

## Fresh-context background and preserved contracts

Project Maker 0.2.0 is a strict TypeScript/ESM npm CLI with Commander, React 19 and Ink 6.8.
It recommends and generates mobile, full-stack web, API, static and CLI starters.
Its four sliders represent persisted GB, monthly customers, maintenance months and tooling quality.
Advanced requirements, policies, official creators, frozen plans, byte replay, doctor and upgrade mechanics already exist.
The existing Ink workbench edits only Profile and returns it before final version resolution.
This task belongs to a proposed TypeScript + Ink workbench improvement, not a language rewrite.

Read AGENTS.md and the named current modules before behavior changes.
Keep pure domain decisions separate from asynchronous services, CLI parsing and Ink rendering.
Use the current pinned dependency set unless a missing documented capability requires a tested change.
Do not implement a second policy engine, creator registry, filesystem publisher or upgrade writer.
Catalogs/policies/packs are declarative data and never supply executable hooks.
Do not execute npm or read files merely because a field re-rendered or a slider moved.

Generation refuses all existing targets, publishes exclusively and writes the completion manifest last.
Clean only owned unchanged files and empty owned directories; preserve ambiguous staging and foreign files.
Application installation is opt-in; verify implies installation and must disclose that.
No telemetry, credential discovery, cloud provisioning, database startup, migration or dev-server auto-launch.
No customer/data slider value proves capacity, price or uptime.
Evidence is scoped to exact inputs/runtime; unavailable/omitted/native/browser/database checks never count as passed.
Next.js/auth/uploads and unexecuted native/live PostgreSQL integrations retain their documented preview gaps.

Keep legacy profiles, version 2 intents, SetupPlan/artifact semantics, both CLI aliases and library exports.
Existing --yes/--dry-run/--json remain headless; JSON stdout stays one result/error without ANSI or UI text.
UI options/input buffers are not source-artifact identity.
A resolved plan is invalidated by any relevant draft/execution edit, and Apply uses the exact reviewed identity.
Centralize cancellation, release all subscriptions/listeners, and preserve source on install/check failure.
A journal is inspectable history, not a crash-atomic transaction or permission to overwrite incomplete output.
A retry may run install/checks only for validated unchanged completed source, never creator/publication/migration.
Managed upgrades retain blockers, precondition checks, backups, journal and manual recovery limits.

## Delivery discipline

Use br for issue/dependency mutations; parent epics group work and are not blockers.
Run npm run check after behavior changes and meaningful task-specific real checks.
Do not add tests that only mirror implementation strings or count skipped live tests as success.
Record observed commands, versions, platform, outcomes and unavailable checks in docs/VALIDATION.md.
Preserve user-created my-app/ and all generated projects outside explicitly owned test directories.
Formatting scripts must remain scoped to maintained files.
Close this task only after its acceptance is demonstrated; new UI work cannot close unrelated old live gates.
