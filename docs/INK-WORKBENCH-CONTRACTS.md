# Workbench implementation contracts

Date: 2026-10-04.
Status: reviewed proposed contracts; implementation acceptance remains pending.
Applies to the TypeScript + Ink workbench release described in INK-WORKBENCH-PLAN.md.

## C01: unchanged engine invariants

Application type and supported generator identity remain validated capabilities.
Catalogs and literal packs cannot supply executable hooks.
Recommendation and policy evaluation remain pure.
No network, subprocess or filesystem write occurs during pure draft preview.
Source publication uses an exclusively created destination and completion manifest last.
Existing destinations, including incomplete ones, are never overwritten by new/apply/replay.
Cleanup removes only owned unchanged files and empty owned directories.
Ambiguous creator files and foreign files remain available for inspection.
Application dependency installation is opt-in.
Cloud provisioning, login, migrations and database startup are not workbench actions.
Telemetry remains disabled where supported; no Project Maker telemetry is added.

## C02: canonical input contract

Define WorkbenchDraft as a typed value independent of React and Commander.
It contains requested profile, requirements and explicitly selected feature IDs.
It contains requested adapter Auto or a supported AdapterId.
It contains channel verified/fresh and offline Boolean.
It contains the validated catalog, ordered policies and optional validated pack/snapshot.
It contains provenance references for explicitly loaded local inputs.
It contains output/cache/npm-cache paths and install/verify flags.
It contains an optional verification environment path reference.
It contains inputRevision as a nonnegative monotonically increasing integer.

Separate field editor text from the last committed typed value.
Invalid buffers cannot reach a planner or operation executor.
Loaded input references contain path and SHA-256 content digest, never arbitrary code.
Secrets read for opted-in verification remain transient coordinator input only.
No environment record is part of WorkbenchDraft serialization.

Normalize new inputs through existing parseProfile, parseRequirements, parseIntent and parsePolicy.
Reuse applyPolicies, analyzeIntent and adapter registry checks.
Preserve defaults -> preset -> imported intent -> explicit flags initialization precedence.
After initialization, user edits replace requested values without reapplying old flags.
Verify true implies install true in effective execution settings.
Clearing verify does not silently clear a separately explicit install selection.

## C03: preview contract

previewDraft returns a tagged valid or invalid result.
A valid result includes requested intent, effective intent, recommendation and normalized features.
It includes explicit versus implied feature reasons and policy-winning reasons.
It includes viable adapter/channel choices and recipe constraints.
It labels evidence not assessed until an explicit bounded local evidence read or resolve occurs.
An invalid result includes stable error code, readable explanation and controlling field IDs.
It may include a last valid recommendation as historical display, clearly labeled stale.
Create and Resolve remain disabled while the current committed draft is invalid.

The draft is never mutated by preview.
Preview does not read process.env, current terminal dimensions or npm configuration.
Capacity, cost and uptime numbers are not manufactured.
Quality floors affect effective generation without erasing the user's requested quality.
Implied dependencies are computed from explicit selections and requirements on each preview.
No incompatible explicit selection is dropped automatically.

## C04: alternatives and recipe contract

Define a shared typed Alternative record with stable ID and selection patch.
Include effective recommendation, adapter intent and supported feature information.
Include topology/storage/operational tradeoffs and policy reasons.
Include evidence scope/status separately from prospective fit.
The selection patch changes only named requested controlling fields.
It never changes loaded policy, catalog, pack, runtime or execution flags behind the user's back.
Apply it through the ordinary reducer edit event and revalidate.

Return at most three choices in deterministic order.
Deduplicate by actual effective recipe/adapter/topology identity.
Filter with the same shared intent analysis used by plan/new.
Do not silently swallow an unexpected programming exception as an excluded choice.
Known invalid choices may include a structured exclusion explanation for the UI.

RecipeDetail is a presentation record over the code registries.
It is not a new executable registry or a replacement catalog.
Unknown recipe IDs are input errors with available IDs.
Existing recipes list JSON retains its documented fields.
recipes show uses a new versioned result rather than reshaping existing output.

## C05: reducer and effect boundaries

Use a discriminated union for screen states and active operation states.
Use stable field/control IDs rather than array offsets as persistent focus identities.
The reducer returns state plus requested effects, or a separate pure effect selector.
Effects are performed by a controller outside component render and reducer evaluation.
No render path invokes resolveSnapshot, applyPlan, publishArtifact or applyUpgrade.
An effect starts once for its unique request/operation ID.
React effect remount/re-render cannot execute a mutation twice.

Legal top-level navigation states include shape, advanced, setup, compare, recipe and inspect.
Resolution states include resolving, resolve-failed and resolved-review.
Execution states include running, cancelling and terminal-result.
Upgrade review is a separately tagged guarded review state.
Rejected actions have a visible reason or a no-op result recorded in tests.
One active mutating operation blocks edits that would change its frozen intent.
Read-only log/focus navigation remains available while it runs.

Every async request captures inputRevision and requestId.
Completion events are accepted only for the active matching request.
New committed draft edits invalidate any resolved plan and execution review.
A dismissed resolution cannot attach a late result.
Changes to colors, viewport or selected log line do not invalidate a plan.

Resolver settlement includes teardown of every owned metadata worker and pending write.
On cancellation or first worker failure, abort siblings, stop assigning requests and await all workers through allSettled or equivalent.
Check cancellation before each subsequent cache write; already committed valid records may remain.
A rejected outer Promise.all alone is not a teardown boundary.
Do not begin replacement resolution until old workers and writes have quiesced.

## C06: frozen review contract

ResolvedReview contains immutable existing SetupPlan and an ExecutionReview.
ExecutionReview schemaVersion 1 binds planId, operation kind and canonical target/cache references.
It contains install, verify, offline and optional verification-env reference metadata.
It has its own SHA-256 canonical JSON digest excluding only creation timestamp and self ID.
When verify and a verification-env reference are selected, explicitly load the bounded regular file before final Review.
Freeze canonical reference, file identity and content digest in ExecutionReview; parsed allowed values remain transient.
Before any execution mutation, re-read through the guarded loader and require the reviewed identity/digest.
Changed content requires a new displayed review and no mutation; when verify is disabled do not read the file.
Selected verification values must be single-line, at most 8 KiB UTF-8 each, and contain no C0/C1/DEL control characters.
Reject CR/LF/control-bearing values with INVALID_VERIFICATION_VALUE before Review/mutation without echoing the value.
This keeps exact supplied-value redaction compatible with bounded logical-line sanitization; unused dotenv keys are never passed onward.
A changed reference or execution option invalidates the review.
The executor validates the current selected reference before reading its allowed values.

The final review displays immutable values from those records.
It cannot render one profile and apply an independently rebuilt flag bag.
Create receives the same SetupPlan identity that was reviewed.
Runtime/compatibility mismatch is a displayed error, not silent re-resolution.
Resolve reads a fresh npm/runtime identity rather than a process-global memo.
ExecutionReview includes the checked npm CLI path/version/entrypoint fingerprint; validate it afresh immediately before execution mutation.
Scope identity caching to one validated operation and bind npm commands to that checked identity.
Changed identity blocks Create/Retry with RUNTIME_CHANGED before creator/publication/install work and requires a new review.
Headless and library execution use the same validation; do not trust a stale long-lived UI cache.
Save plan is an exclusive new-file write of the existing SetupPlan schema.
Saved plan files do not contain UI preferences or live secrets.

Auto adapter behavior is shared with headless planning.
Verified-scope mismatch retains the existing bundled fallback and correct unverified status.
Fresh resolution freezes a candidate and never promotes it.
Explicit snapshots preserve their supported exact identities and validation errors.
Final review distinguishes prospective upstream output from materialized inventory.

## C07: event schema

OperationEvent schemaVersion 1 is a strict tagged union.
Header fields: runId, sequence, observedAt, type and optional planId.
runId is a validated UUID-like random operation identity, never a path supplied by the event.
sequence is strictly increasing within one operation.
observedAt is an ISO timestamp.
Payload is selected by type and rejects unexpected properties.

Required event types:

- operation.started: operation kind, frozen review identity and runtime identity.
- phase.started: phaseId and sanitized human label.
- phase.output: phaseId, stream stdout/stderr and sanitized bounded text.
- phase.finished: phaseId, outcome, exit/signal information and observed duration.
- source.published: canonical target, source artifact identity and manifest identity.
- lock.captured: installed artifact identity and lock digest.
- operation.cancelling: user/signal/timeout origin and teardown status.
- operation.finished: separate source/install/verification status and result record reference.
- operation.warning: bounded known-code issue such as truncated output or failed observer.

Use existing fixed runner phase names where available.
Examples include creator-install, template-download, creator, install, compatibility, checks and build.
Additional orchestration phases such as publication and source-capture have fixed code-owned IDs.
Do not accept arbitrary phase IDs or argv from catalogs as executable instructions.
Phase labels and outcomes are presentation data; completed evidence remains in existing SetupEvidence.

Do not equate an aggregate phase failure with every skipped runtime stage failing.
Use the original result stage's passed/failed/unavailable/omitted status.
Retried verification records new observations without fabricating creator execution.
Every observer subscription returns a disposer and receives only immutable bounded values.

RunnerOptions adds a separate internal lifecycle gate interface, not an awaited UI observer.
beforePhase and afterPhase return Promise<void>; the runner awaits beforePhase before spawn and afterPhase after child close.
The coordinator owns those gates and uses them for required journal persistence/cancellation checks.
Failure of beforePhase prevents spawning; afterPhase failure preserves observed child outcome and reports journal failure separately.
onEvent/onPhase observers remain synchronous optional presentation notifications with isolated exceptions.
Pipe drainage never awaits a renderer or slow external subscriber.

## C08: log bounds and control handling

Choose explicit named limits in code and test them at their boundaries.
Initial planned limits: 16 KiB logical line, 256 KiB UI ring, 8 MiB persisted operation log.
Limit persisted semantic event records to 10,000 and 256 KiB per record.
Limit operation intent/result JSON to 8 MiB before parsing.
These are maintenance bounds, not performance claims.
Changing a limit requires corresponding boundary tests and documentation.

Use incremental UTF-8 decoding separately for stdout and stderr.
Assemble a logical line until newline/carriage-return boundary or process close.
Do not emit partial unsanitized text while awaiting another chunk.
Strip all terminal control sequences, including split CSI and OSC.
Only ordinary text/newline and controlled tab expansion reach Ink or saved logs.
Apply terminal-safe display conversion to every untrusted presentation value, including paths/errors, imported descriptions, artifact details and upgrade preview text.
Keep raw engine bytes/digests unchanged and label previews when control characters were removed.
Audit records store upgrade action/hash/review identities rather than copying raw three-way text into display logs.
Replace an overlong logical line with one truncation notice and discard until its next boundary.
Sanitize completed bounded lines and redact explicitly passed verification secret values.
Known URL credentials/token/password patterns are redacted across original chunk boundaries.

Keep stdout/stderr identity without claiming an exact cross-stream ordering guarantee.
Ordered emitted events represent the coordinator's observed order.
Persist structural boundary events separately from large text output.
Drop/coalesce log output only with an explicit count/notice once bounds are reached.
Never drop source-publication, cancellation or final-result structural events.
If the structural journal cannot persist a required event, stop/cancel the operation as described in C09.

## C09: journal contract

Store operation state under cache/runs/<runId>/.
Required execution journals cover creator/publication/install/retry/export/replay/upgrade operations.
Metadata resolution uses existing guarded cache writes and a request identity; it is not a retry-authorizing journal.
Create the run directory and intent.json exclusively with private file modes where supported.
Do not follow symlinks or overwrite unknown records.
intent.json is immutable and contains plan/review identities plus transient-reference metadata.
Operation intent is a tagged union: generate uses SetupPlan/ExecutionReview, replay/export use artifact and reviewed destination, upgrade uses a preview-free audit projection, and retry uses original run/source identity plus reviewed settings.
UpgradeAudit contains only review ID, project/base/target/state identities, explicit choices, actions and before/after hashes.
The complete engine review, including raw local/base/target previews, stays transient for display/apply and never enters cache audit intent/events/results/log exports.
Project-local engine-owned backups remain necessary recovery data; report their location without copying their contents into cache history.
Each variant stores only its supported bounded records and rejects arbitrary executable options.
events.ndjson contains strict semantic boundary events; phase output goes to operation.log.
result.json is an exclusive terminal-result record.
Each attempt's SetupEvidence is exclusively stored under cache/runs/<runId>/evidence.json with its own digest/path in the result.
The same source/lock artifact may have many distinct attempt records; artifact identity is not an attempt identity.
Never overwrite or reuse another attempt's evidence sidecar; legacy artifact-derived sidecars remain read-only history.
Add an actual evidencePath result field where compatible and print that path rather than constructing an artifact sidecar guess.
Reader code validates bounded records, monotonic sequence and matching run IDs.
Unknown newer versions are inspectable as unsupported, never retryable.

Persist intent and a start boundary before creator execution or target mutation.
Persist phase-start boundary before the corresponding external mutation.
Flush/fsync required boundaries using a owned file handle before starting subsequent mutations.
Record publication completion only after the engine's valid manifest-last completion.
Record lock capture only after validated installed artifact/state capture.
Do not require filesystem-level atomic visibility of multiple files.

All entry points use one shared target-mutation lock protocol: initial post-publication install/check, retry, and upgrade apply.
Upgrade apply acquires that lock before reading/rechecking mutation preconditions and retains it through managed-state advancement.
New source/replay/export destinations are protected by their existing exclusive destination reservation.
They acquire the target lock before any subsequent install/check work; a competing lock prevents that work and leaves source intact.
Persist the applicable non-setup completion event: artifact.exported, artifact.replayed or upgrade.finished, rather than inventing source.published for every action.
These event payloads include observed artifact/destination or upgrade review/backup/state identities and strict bounded status.

Record owned staging/backup resource allocation before dependent child/action work starts.
Allocation has a typed resource.allocated boundary carrying its validated owned path and role; failures return typed known retained resources.
Never recover a staging path by parsing human error text or recursively searching unrelated temporary folders.
Generate/replay completes through validated project manifest/artifact identity; export through exported artifact.json plus blob inventory.
Upgrade completes through successful managed-state advancement and reports backup/completed-action identities for partial outcomes.
At a terminal outcome, exclusively write/fsync result.json, then append/fsync operation.finished referring to that result.
A valid result with a missing finished boundary is reported with an audit gap and reconciled against actual source/lock/state.
Reserve structural journal capacity for cancellation/resource/final records; preflight bounded upgrade inventories against that budget before mutation.

An incomplete trailing NDJSON line does not invalidate previously validated lines.
Report incomplete record and last validated boundary.
Never infer a passed phase from a phase.started event without a matching finished event.
If crash occurred between publication and its journal event, inspection verifies actual manifest/artifact bytes before recognizing source ready.
No creator, npm or migration executes during reconciliation.

Journal write failure before a mutation blocks it.
Journal write failure during active child work requests cancellation and preserves the original error.
Log-budget exhaustion produces truncation status, not an operation failure.
Log I/O failure produces a visible warning and stops at the next safe boundary if required history cannot be retained.
Existing legacy setup-run records remain read-only history with no automatic retry eligibility.

## C10: cancellation contract

The application coordinator accepts an external AbortSignal and owns at most one controller.
It registers CLI SIGINT/SIGTERM listeners once per active operation and always removes them.
The Ink controller sends Ctrl+C through the same cancel method rather than independently exiting.
First cancellation requests orderly runner shutdown and owned-file cleanup.
Repeated cancellation requests the runner's immediate-child-termination path.
No signal handler deletes arbitrary paths or trusts journal PID strings as kill instructions.

Underlying node subprocesses keep shell false and fixed reviewed command identities.
Preserve process-group shutdown on POSIX and guarded taskkill behavior on Windows.
Wait for child close before declaring it stopped.
Unproven child shutdown is recorded uncertain/unavailable rather than passed.
Do not report Ctrl+C success merely because Ink unmounted.

Finally releases timers, subscriptions, event streams and terminal state on ordinary handled exit.
SIGKILL and machine failure have no terminal-cleanup guarantee.
Use exit code 130 for user cancellation in existing CLI contexts.
Timeout and setup failures preserve their existing failure conventions.
Unavailable verification stages remain independent from cancellation outcome.

## C11: publication and result contract

The executor delegates to existing materialize/publish/install/verify mechanics.
It does not refresh the reviewed snapshot or change the creator identity.
Record source-ready only after manifest validation succeeds.
Keep source artifact and installed artifact as distinct identities.
Keep the original source manifest immutable after installation or failure.
Result includes canonical project path, known staging leftovers and artifact/evidence references.
Source, install and verification each have explicit status.

An install failure retains source and any actual npm-generated state.
A verifier failure retains the project and evidence.
All PhaseResult.output, ProjectError details, evidence details, terminal results, JSON errors and exported summaries use the same bounded supplied-secret redaction as event/log output.
Preserve existing shapes while removing explicitly supplied verification values and known credential patterns from every result/error/evidence text path.
Omitted/unavailable checks do not become passes in the result screen.
Printed commands come from actual generated package scripts.
No dev server, database or cloud process starts as a post-generation convenience.

## C12: retry contract

runs retry supports source-complete install/check retry only.
It never re-enters a creator, publication or migration phase.
Legacy records, corrupt identities, unsupported versions and incomplete manifests are not retryable.
Reconcile recorded target with its actual canonical path and validated source artifact.
Read and verify owned inventory, regular-file/link/case constraints and hashes before mutation.
Check current project-maker.state.json and captured lock identity where available.
Unexpected source/lock/state changes require manual inspection or a new managed review.

RetryEligibility is a strict schemaVersion 1 eligible/blocked result with allowed actions and stable reasons.
Read-only reconciliation returns provisional eligibility without acquiring or creating a target lock, journal or host identity.
Only an explicit Retry obtains the target lease and repeats the full authoritative source/state/lock comparison before mutation.
Inspection remains available with live, malformed or abandoned locks and leaves their bytes/identity untouched.
It binds original run/plan/source IDs, canonical target identity, manifest digest, managed-state digest or explicit absence, and lock disposition.
Compare source-artifact entries including executable modes, ancestors, case collisions and hardlinks.
Do not recursively import node_modules, recipe-defined build outputs, .project-maker operation metadata or application data into the source inventory.
Unowned extra files outside managed paths are preserved; collisions at owned source/reserved metadata paths block.
Captured-lock branch requires matching installed artifact/state and identical current lock bytes.
No-lock branch requires absent captured installed state and actual reviewed lock absence.
Divergent managedArtifact, pending installation-after-upgrade or interrupted upgrade blocks retry of the old run.

Capture a new immutable retry intent referencing the original run and current review.
Create a new run ID; do not append successful results into the failed run.
Require an explicit --install and/or --verify choice or the corresponding reviewed UI action.
With a valid captured lock, use npm ci and revalidate lock identity afterward.
Without a captured lock, npm install is eligible only when reviewed lock absence still holds under the target lock.
Any present uncaptured package-lock.json blocks automatic retry, even if a failed npm invocation may have created it.
Do not delete, trust or silently adopt that lock; explain manual inspection or replay to a new destination.
For eligible absence, disclose npm install as newly resolving transitive dependencies.
Recheck direct package pins and capture a new installed artifact after success.

Use an exclusive project-owned lock for any install/check retry that could mutate the same target.
Validate ancestors, lock inode/token and ownership before cleanup.
Do not delete or replace a foreign, malformed or live-owner lock.
Do not automatically release a timestamp-old lock.
Lock path is <project>/.project-maker/operation.lock; runtime metadata is reserved outside the source artifact inventory.
Its strict bounded record contains schemaVersion, runId, random ownership token, PID, host-instance identity and createdAt.
Store a random host-instance identity in a private tool-owned OS-local temporary directory separate from portable source cache/export.
If the host identity is missing, changed, inaccessible or copied without provenance, absent-owner proof is unavailable.
An explicit runs release-lock <run> --project <path> --yes action requires matching current host-instance identity and process.kill(pid, 0) yielding ESRCH.
Alive/reused PID, EPERM, another host, unsupported probe or ambiguous result blocks release; no signal other than the read-only zero probe is sent.
Immediately before unlink, compare the original opened handle and current pathname dev/inode/link/type/size/hash/token identities.
Preserve a replacement/linked/foreign lock; release checks are cooperative guards, not a hostile-race OS transaction.
If that proof is unavailable, retain the lock and offer inspection/replay to a new destination.
PID reuse may conservatively block a release; never kill that PID.

No application-data rollback or lifecycle-script confinement is promised.
Detected user/concurrent changes stop the retry and retain evidence.
Source inventory equality is a precondition check, not an OS transaction.
Current generation version/runtime compatibility is checked before execution.

## C13: diagnostic and artifact views

Doctor consumes a frozen plan and explicit output location when available.
Its probes remain bounded fixed read-only commands.
UI refresh requests another diagnosis explicitly; rendering does not repeat subprocesses.
Required readiness and optional missing native/database tools remain distinct.
No automatic repair button executes installation, login or service startup.

Cache inventory consumes existing guarded cacheInventory output.
Artifact inspection validates supported artifact schema and bounded inventory.
Export writes to a reviewed exclusive new destination through existing exportArtifact.
Replay writes a new project through existing exclusive publisher after a frozen review.
Neither action claims dependency installation is possible offline.
Prune stays an explicit existing CLI mutation and is not exposed as a background effect.

## C14: upgrade view

Upgrade UI calls the existing planUpgrade/applyUpgrade service.
Display blockers/conflicts and preserve bounded text/binary preview notes.
Explicit keep-local changes require recomputation and a new displayed review digest.
Apply is enabled only for a reviewed zero-blocker/zero-conflict engine result.
The engine's preconditions are checked again at apply, regardless of UI enabled state.
Apply uses the same project operation lock as initial installation and runs retry.
Journal/backup locations and partial completion appear in failed/cancelled results.
Source update does not mean installation, migration or installed-app checks passed.
No automatic rollback, migration or dependency installation is added.
Supported headless and library mutation entry points use the same target-lease service; a renderer-only lock is insufficient.
Acquire the lease once for the coordinated operation, with validated internal lease handles for nested mechanics rather than recursive self-locking.

## C15: terminal modes

--ui auto uses the current new command's interactive default only on a suitable TTY.
Existing maintenance text output remains the default.
--ui ink explicitly requests an Ink view and requires raw-mode input plus terminal output.
--ui plain emits existing text and requires --yes/--dry-run for new.
--json rejects explicit Ink mode and suppresses all Ink rendering.
For new, explicit --ui ink combined with --yes, --dry-run or --json fails UI_MODE_CONFLICT with exit 2 before any read/resolve/mutation, on TTY and non-TTY alike.
For new with --ui auto, any --yes/--dry-run/--json selects the existing headless path; plain requires --yes or --dry-run.
All commands reject --ui ink with --json; maintenance auto/plain preserves existing text behavior.
Dry-run never exposes an executable Create action.
Unsupported/non-TTY interactive use produces a structured TERMINAL_REQUIRED-style error.
It never generates from defaults merely because a terminal was absent.

Use Ink 6.8.0 supported render lifecycle and accessibility options.
Screen-reader rendering avoids spinners, noisy announcements and color-only information.
NO_COLOR is honored; TERM=dumb uses plain output or explains headless flags.
Startup, handled errors and cooperative cancellation clean up the owned Ink instance.
No production dependency on a native PTY addon is introduced.

## C16: navigation and dimensions

Tab/Shift+Tab cycle enabled control IDs in document order.
Arrows select local control values rather than globally changing unrelated fields.
Enter commits the focused editor or activates the focused action once.
Escape backs out one local/editor/view level; Ctrl+C cancels current work.
Printable shortcuts are suspended during text/numeric/path editing.
Keep q printable in names and paths.

Observe rows and columns and keep focused controls visible after resize.
Target layouts: 120x40, 80x24 and 60x24.
Below 60x18, render a size-help view with resize and exit actions.
No minimum component width exceeds actual terminal width.
Long/error/log content uses bounded scrollable viewports.
Terminal cell width rather than string length governs clipping where necessary.

## C17: acceptance evidence

Pure/stream UI tests prove their specific contracts, not native or browser execution.
Real PTY tests spawn the actual built CLI and observe keys, resize, signals and exit.
Use prompt/state predicates and deadlines instead of fixed long sleeps.
Test addon-load failure as unavailable/failure, never as successful acceptance.
Keep terminal-test native dependencies in an independently installed test workspace.
Record host OS, Node/npm versions, terminal dimensions and test suite identity.

At least one built-in baseline generation runs through the full interactive coordinator.
At least one official Vite pipeline runs creator/install/check/build with exact observed versions.
Existing starter/package validation remains required for relevant regression scope.
Platform support claims are restricted to the actual passing platform cells.
Unexecuted browser/native/database acceptance stays explicit in docs and existing br tasks.
No workbench task closure is evidence that those separate live gates passed.
