# Workbench planning review and validation

Date: 2026-10-04. Status: planning complete and ready for implementation. Four independent plan reviews and six author bead audit/polish passes are complete. No workbench implementation acceptance is claimed.

## Method and provenance

The user selected TypeScript + Ink and invoked planning-workflow.
AGENTS.md authorizes read-only review agents for that workflow.
Each review round starts with a fresh agent context and a standalone task read before the wider package.
Reviews cover the main plan, implementation contracts, all twelve tasks, the dependency manifest and relevant current code.
The author grounds source findings in the checkout and integrates accepted changes into normative files.
Reviews are planning evidence, never terminal/framework/database runtime evidence.
No GPT Pro web session or unavailable model is claimed.
The original implementation and dynamic-setup review history remains separate in REVIEWS.md and ROADMAP.md.

## Round 1: shared lifecycle and recovery contracts

Reviewer: fresh read-only ink_review_1 agent using the inherited reasoning model.
Standalone sample: U08 before reading other context.
Verdict: coherent direction, structurally incomplete for implementation handoff.
The reviewer confirmed an acyclic DAG, closed named external prerequisites and a path from every task to U12.
It found eight concrete defects/refinements and no dependency deadlock.

Accepted and integrated:

1. Shared target lease across initial install/check, retry and upgrade application, including headless/library entry points.
2. Awaited internal before/after mutation gates separate from optional synchronous UI/phase observers.
3. Concrete retry eligibility branches, source versus non-source inventories, managed-state freshness and present-uncaptured-lock rejection.
4. Resolver first-failure/cancellation teardown that aborts siblings and awaits every worker/write before replacement.
5. Explicit bounded verification-env load/digest before final review, transient values and revalidation before mutation.
6. Immutable per-attempt evidence paths so identical source/lock artifacts do not collide or overwrite history.
7. Typed operation/resource/completion variants, result-before-finished ordering and reserved terminal journal capacity.
8. Terminal-safe presentation of all imported/local text, preserving raw bytes and review identities.

U02/U08/U10 now name the common lock and abandoned-lock proof.
U08 adds headless selectors, record/result/eligibility shapes and source/state/lock checks.
U01/U06 explicitly own resolver quiescence and reviewed dotenv identity.
U02/U08 name run-scoped evidence and immutable retry identity.
U09/U10 cover imported descriptions and three-way preview control sanitization.

Rationale spot checks passed for keeping the language/pins, sharing services, a reducer without another dependency, separate native PTY test tooling and honest local journals.
The round changed shared contracts substantially, so it did not establish steady state.
Some initial findings were sent and integrated while the reviewer completed source checks; subsequent rounds review the final integrated package afresh.

## Validation after round 1

The author parsed the task manifest and checked all twelve task references.
The U-task dependency graph was acyclic and all tasks reached U12.
All five named external prerequisites were confirmed closed through br at planning time.
Standalone U08 gaps were expanded; a later fresh-context read must verify sufficiency.
Every task contains acceptance, independent checks, dependencies, consumers and preserved repository contracts.
Maintained planning documents/tasks were formatted with the installed Prettier.
No behavior tests or live acceptance are claimed by that formatting check.
Source/runtime files were snapshotted to verify this remains a planning pass.

## Round 2: privacy, inspection and mode selection

Reviewer: fresh read-only ink_review_2, gpt-6.1-sol with high reasoning.
Standalone sample: U10 before wider context.
Verdict: U10 is independently actionable with its named U02/source contracts; four localized structural corrections remained.

Accepted and integrated:

1. Upgrade cache audit stores a preview-free projection of identities/actions/hashes/choices; complete previews remain transient and project-local backups stay distinct.
2. Supplied-secret sanitization also covers legacy PhaseResult output, error/JSON details, evidence, results and exports, with independent leak scans.
3. Read-only inspection returns provisional eligibility without a target lease or host-identity write; explicit Retry repeats authoritative checks under the lease.
4. Explicit Ink plus new-command headless flags is an exit-2 UI_MODE_CONFLICT before effects; auto/headless precedence and dry-run no-Create behavior are explicit.

The reviewer validated twelve tasks, 38 internal edges, an acyclic graph and a path from every task to U12.
It confirmed the five external prerequisite issues were closed from the exported br records.
Five rationale checks passed for the selected stack, reducer scope, shared services, awaited persistence gates and separate PTY tooling.
The revisions changed localized contracts, so steady state was not yet reached.

## Validation after round 2

The producer/consumer task descriptions were updated with each accepted correction.
Current contracts explicitly distinguish cache audits, transient engine reviews and project-local recovery backups.
All changes were formatted against maintained documents.
No runtime/PTY/browser/native/database acceptance was executed or claimed.

## Round 3: adversarial redaction and live tool identity

Reviewer: fresh read-only ink_review_3, gpt-6.1-sol with high reasoning.
Standalone sample: U09 before wider context.
Verdict: no architectural blocker or dependency deadlock; two bounded acceptance refinements.

Accepted and integrated:

1. Explicit selected verification values must be single-line, control-free and at most 8 KiB; invalid values fail before Review/mutation without echoing them.
2. Resolve and execution validate a fresh npm identity, with operation-scoped caching and checked CLI path/version/entrypoint fingerprint.

The multiline case was grounded in current parseEnv use and checked against the [Node 24 dotenv specification](https://nodejs.org/docs/latest-v24.x/api/environment_variables.html#variable-values).
The author verified that primary document; this was documentation research, not a runtime test.
The npm identity issue was grounded in the current process-global memo in src/setup/runner.ts.
U01/U02/U06 now own the loader/identity changes and independent rejection/leak fixtures.

Standalone U09 was independently actionable after its declared dependencies.
The reviewer confirmed twelve nodes, 38 internal edges, no unknown/cyclic task references and all tasks reaching U12.
Task-file dependencies matched the manifest, and all five external prerequisites were recorded closed.
Five architectural rationale checks passed.
The remaining changes were localized; the reviewer did not independently measure a previous immutable snapshot diff.

## Validation after round 3

Required producer/consumer descriptions and contracts were revised and formatted.
Round 1 and round 2 integrated-package hash snapshots are retained in owned temporary planning records.
The current graph still names the same dependencies and tasks.
Independent final review will check steady state before br conversion.
Runtime implementation remains unchanged and no new live acceptance is claimed.

## Round 4: final independent steady-state review

Reviewer: fresh read-only ink_review_4, gpt-6-astra with high reasoning.
Standalone sample: U06 before wider context.
Verdict: architecture/contracts at steady state; no actionable blocker or structural correction.
The reviewer found another structural round unnecessary and approved planning handoff readiness.

It independently parsed twelve tasks and 38 internal edges.
Markdown dependencies matched the manifest, the graph was acyclic and every task reached U12.
All five external prerequisites were confirmed closed in exported br records.
U06 supplied enough source/background/dependency/behavior/failure/test context for a fresh implementer.
The selected-value and fresh-identity refinements were consistent across producer/consumer documents.

Five rationale checks passed for shared services, reducer scope, separate PTY tooling, requested/effective intent and review after resolution.
The reviewer grounded npm identity authority in the current source memo.
No files or tasks were changed by the reviewer and no runtime acceptance was claimed.
The complete review chain used fresh contexts and two explicitly selected reasoning models in later rounds.

## Bead conversion and six author audit/polish passes

The reviewed tasks were created through br under epic pm-6cc.
Each stored task has its complete standalone Markdown description, separate unchecked acceptance criteria, priority, labels and actual blocker identities.
These six author passes audit the stored records and their source documents; they are distinct from the four independent model reviews above.
No additional agent review or executed product acceptance is implied by a bead audit.

1. **Standalone content and fidelity.** Read all twelve stored descriptions, compare them byte-for-byte with the formatted task files, and check background, scope, touchpoints, contracts, acceptance and independent checks. All twelve match. The external blocker labels were polished to name F01/F03/F08/F14/F20 rather than repeat their IDs, and the epic explicitly says implementation has not started.
2. **Dependency and handoff graph.** Read every task's stored dependencies against the manifest. Confirm 38 internal plus five closed-external blocker edges, twelve nonblocking parent edges and seven nonblocking related edges. Every task reaches U12; the epic never blocks its own children. br reports no cycles and only pm-6cc.1 is ready among workbench tasks.
3. **User flow and feature preservation.** Check the shared intent/parity service through slider/advanced/feature/policy editing, alternatives/evidence, explicit resolution, final frozen review, observed results and inspection/upgrade views. Requested versus effective choices, headless precedence and exact reviewed execution remain consistent. No feature was removed during conversion.
4. **Lifecycle, privacy and filesystem guards.** Check the producer/consumer contracts for awaited journal gates, resolver teardown, supplied-value rejection/redaction, fresh npm identity, shared leases, source-ready eligibility, uncaptured-lock refusal and preview-free upgrade audits. Retry stays limited to validated install/check work and preserves ambiguous or changed files. No structural correction was needed.
5. **Independent verification and evidence limits.** Check each task's meaningful semantic/CLI/filesystem/child oracle and the dedicated real PTY task. Native test tooling stays outside production dependencies, deliberate fault cases must fail, and unavailable platform/browser/native/database checks never become passes. These are planned implementation checks, not results of this planning pass.
6. **Release closure and existing work.** Check U12's complete dependency gate, installed-package/bin verification, baseline/Vite flows and documentation limits. Add precise planned-overlap comments to F09/F13/F21/F23/F26/F27/F28 through br without changing their statuses. All twelve new tasks and their epic stay open; no old live acceptance gate is closed by UI planning.

The final stored descriptions preserve the independently reviewed contracts; the conversion added issue identities and acceptance fields, not new product behavior.
The dependency manifest records actual IDs, four review rounds, implementation not started and the first ready task.

## Final observed handoff checks

- `npm run format:check` passed on maintained repository paths.
- `br dep cycles` reported no dependency cycles.
- `br ready --label ink-workbench --type task --json` returned only pm-6cc.1.
- Final br readback matched the epic and all twelve formatted task descriptions; acceptance remained unchecked and all implementation tasks remained open.
- Related old issue statuses matched their pre-comment snapshot.
- SHA-256 comparison confirmed all 71 snapshotted source/test/script/catalog/config files unchanged, with no new or removed files in those module directories.

The changes are documentation and task records. Root behavior tests, starter verification and live PTY acceptance were not rerun as part of this planning pass.

## Implementation handoff

Use `br ready --label ink-workbench --type task --json` to select ready work.
The first task is pm-6cc.1 (U01), shared typed intent/planning/presentation service extraction.
Read its standalone description and AGENTS.md before changing behavior.
Close each implementation issue only after its acceptance is demonstrated and recorded.
The reviewed plan is ready; the enhanced workbench runtime is still to be implemented.
