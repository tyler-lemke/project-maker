# Implementation contracts

These contracts supplement PLAN.md and are normative for the MVP.
Threshold values remain replaceable policy preferences.

## Profile serialization

Profiles contain only the ten documented fields, with no functions or arbitrary extension keys.
Importing a profile merges it with catalog defaults before validation.
Preset selection merges after defaults and before imported profile/explicit flags.
Explicit flags merge last, and the positional project name is authoritative for `new`.
Unknown preset IDs fail with a list of valid IDs.
The workbench gets the exact normalized profile used by noninteractive commands.
One profile serialized as JSON can be reused by `recommend --profile` and `new --profile`.

## Rule phases

Phase 1 is hosting.
Its conditions can read app, dataGB, users, lifetimeMonths, quality and teamSize.
The last matching hosting rule wins; then the explicit cloud override applies.
Server phases 2 and 3 run only for web/API. Mobile/static map to client topology and CLI to thin topology.
Their device/browser/file storage is immutable, even for long lifetime, large data or large teams.
Phase 2 is topology.
Its conditions can additionally read effective hosting.
The last matching topology rule wins; then the explicit architecture override applies.
Phase 3 is storage.
Its conditions can additionally read effective topology.
The last matching storage rule wins.
Client-only apps then receive immutable local/client storage identities.
Final validation rejects server SQLite for nonlocal hosting.
Final validation rejects server architecture overrides on client-only apps.
A catalog whose defaults/rules select an incompatible final combination yields a recommendation error.
There is no silent correction of an invalid custom policy.

The `when` array is conjunctive: every condition must match.
Rules with no conditions deliberately provide an unconditional override.
The input field's type determines the condition value's permitted type.
Numeric comparisons are permitted only for numeric fields.
`in` accepts a nonempty homogeneous list of at most 20 allowed values.
Unknown fields, categories, operators, enum values and source URL protocols fail validation.
Catalog sources provide documentation for technology capabilities; numerical thresholds remain explicitly heuristic.

## Quality tiers

The catalog declares four tier IDs in order: prototype, balanced, production, rigorous.
Their minimums must strictly increase from zero and remain <=100.
The engine selects the last tier with min <= profile.quality.
The tier IDs select immutable supported tooling implementations.
Changing display copy cannot change installed technology identity.
All tiers include TypeScript and behavior tests.
Balanced and above add ESLint and Prettier.
Production and above select stricter TypeScript lint rules. Core behavior tests and server input validation remain present at every tier.
Rigorous additionally adds coverage configuration and a boundary checker.
The boundary checker must reject real prohibited imports; it must not simply print success.
Coverage thresholds apply to pure domain logic with enough actual branches tested.
No test is added solely to inflate coverage.

## Recommendation output

Machine output has schemaVersion, generatorVersion, profile, catalog identity/digest,
recipe ID, immutable stack identity, hosting, topology, storage, localStorage,
qualityTier, tooling list, decisions and considerations.
Every decision has category, value, rule ID, reason and source.
Explicit overrides use stable `user-override` identifiers.
Default decisions explain a curated baseline rather than pretending a rule matched.
Considerations distinguish capacity measurement from customer count.
Large data asks for index/query-plan/backup planning without asserting a number of requests handled.
Mobile/static/CLI high-scale profiles explain that server scale requires a separate backend/workload decision.
The UI shows local development storage alongside the deployment recommendation.

## Generated files

The file map is a string-to-string dictionary.
Paths are UTF-8 relative POSIX paths.
Paths cannot start with `/`, contain `\\`, contain null/control characters, or contain `.`/`..` segments.
Empty segments, trailing separators, Windows reserved device names and trailing dot/space segments are invalid.
Duplicate names are checked case-insensitively for portability.
Case-insensitive file/directory prefix conflicts are invalid.
`project-maker.json` is reserved and is written by the generator last.
No pack can replace it, including through a case variant.
Directory names `.git`, `node_modules` and `.beads` are invalid output path segments.
Unknown replacement tokens fail before any file writes.
No remote URL fetch occurs in generation.

## Filesystem operation

Resolve an existing output parent with realpath.
Derive one child name from the validated project name.
Exclusive mkdir is the destination reservation.
An already existing directory/file/symlink fails regardless of emptiness.
The successful operation records destination identity.
Subdirectories are created exclusively and their identities are recorded.
Files are opened with exclusive creation and their identities recorded before writing.
The generator checks abort state between each mutation.
On ordinary abort/failure, it unlinks only owned files with unchanged identity.
Owned directories are removed only when empty, in reverse depth order.
Foreign paths are preserved and reported as cleanup leftovers.
The completed manifest is the last file; only valid complete JSON with all expected hashes records completion.
A present but truncated/malformed manifest indicates incomplete output. Fault injection covers interruption during the final manifest write.
Installed node_modules and package-lock.json are intentionally outside the pre-install provenance.
Install failure preserves the generated project.
Crashes may leave an incomplete destination; no automatic retry removes it.
The CLI reports inspection advice when it finds an incomplete existing target.

## PostgreSQL and local development

Server starters always provide an operational local SQLite path.
A PostgreSQL recommendation additionally includes the pg optional dependency,
Compose databases, PostgreSQL adapter and activation instructions.
DATABASE_URL switches a monolith/tasks service to PostgreSQL.
ACTIVITY_DATABASE_URL switches the activity service separately.
With no database URL, local SQLite is used and printed in development startup logs.
A PostgreSQL recipe requires its database URL under NODE_ENV=production; services require both URLs.
Missing production configuration fails before creating any local substitute database.
With a configured URL, missing pg or connection failure is fatal; no SQLite fallback.
Separate services cannot share one SQLite file.
Compose PostgreSQL services have separate credentials/databases/volumes.
The initial migration is idempotent and versioned in source.
Initial schema is established before the service listens.
Migration errors close opened connections.
Before introducing concurrent production migrations, replace bootstrap migration with a single release migration job.
SQL parameter binding is mandatory for user-provided values.
Table names are fixed by source code and never user input.

## Server lifecycle

Fastify application factories can be tested without opening a TCP port.
Factories accept a persistence instance whose close hook runs with app.close().
Listening entrypoints are separate and register SIGINT/SIGTERM shutdown.
PORT is an integer 1–65535 and invalid values fail startup.
Default local bind address is 127.0.0.1.
Container instructions set HOST=0.0.0.0 explicitly.
Health checks expose status and never credentials or raw environment values.
Unexpected request errors return a generic message while the server logs the cause.
No permissive cross-origin middleware is needed: web and API share one origin in production.
Production static serving handles only generated browser assets beneath the resolved dist/web directory.
Unknown `/api` paths return JSON 404, not the SPA document.
Unknown client routes can receive the SPA document.
File requests cannot traverse outside dist/web.

## Microservices

Tasks and activity are independent HTTP services with separate persistence.
The gateway forwards `/api/tasks` to tasks and `/api/activity` to activity.
Gateway upstream bases come from validated HTTP(S) environment URLs.
User path segments cannot replace an upstream authority.
Each upstream request has a bounded timeout.
Network failure returns 502 and timeout returns 504.
Upstream validation/error status passes through without converting it to success.
Activity is an independently editable activity journal, not a promised transactional task event log.
Task mutation never depends on activity availability.
The README describes how to introduce an outbox if automatic transactional events are required.
Services are independently runnable with npm scripts and production JS entrypoints.
A supervisor starts processes and terminates siblings after an unexpected failure.
SIGINT/SIGTERM terminates children, then escalates after a bounded grace period.
The supervisor does not silently leave orphan listeners.

## Browser UI

Generated web/static browser UI uses a cohesive dark-neutral/amber visual system.
It includes task creation, completion, deletion, counts and empty states.
Forms have visible labels, keyboard focus and accessible live status.
Buttons reflect pending requests and prevent duplicate submissions.
Request errors preserve current tasks and expose retry instructions.
Tasks are loaded before editing is enabled.
Static localStorage failures are shown; they do not erase the user's task list.
Corrupt persisted JSON fails visibly without overwriting it on the first render.
All updates use immutable state and functional updates where stale closures can arise.
Network results check HTTP status before decoding data.
The API list is bounded, and README explains the sample is not a workload benchmark.
Generated product UI does not expose generator implementation details.

## Mobile UI

Expo entrypoint registers the root component without requiring Expo Router.
SDK, React, React Native and Expo FileSystem versions are compatible as a set.
Native persistence uses the documented Expo FileSystem File API. Each save creates a new uniquely numbered snapshot, validates it, and retains earlier recovery generations. Loading chooses the latest valid snapshot; all-corrupt storage fails visibly. No File.move overwrite is treated as atomic replacement.
Web persistence uses localStorage, selected behind the platform boundary.
Persistence initialization completes before writes are possible.
Write failure preserves current committed state and reports an error.
The layout uses safe-area handling, keyboard accommodation and generous touch targets.
Web export is an integration check; it does not prove a native emulator/device run.
Native validation limitations must be explicitly reported.

## CLI starter

The generated CLI supports `add TITLE`, `list`, `done ID` and `remove ID`.
Its data file resides in an explicit user config directory or --data-file location.
Nonexistent IDs fail with a nonzero code.
JSON output is parseable and does not contain color or banners.
Writes use temporary-file then rename for file-level publication.
An exclusive lock prevents lost updates from two local processes.
A stale lock is reported with inspection/recovery instructions, not silently removed.
Reading corrupt data fails rather than overwriting it with an empty list.
Build creates distributable ESM JS and package.json provides a bin entry.

## Independent acceptance profiles

1. Weekend: web, 0.1 GB, 50 customers, 0.25 month, quality 15, local -> thin/SQLite/prototype.
2. Default: web, 10 GB, 1,000 customers, 12 months, quality 65 -> thin/PostgreSQL deployment + local SQLite/production.
3. Startup: web, 50 GB, 10,000 customers, 36 months, quality 70 -> modular/PostgreSQL/managed/production.
4. Solo audience: API, 0.1 GB, 10 million customers, 1 month, team 1 -> thin, with capacity planning consideration.
5. Durable: API, 1 GB, 100 customers, 120 months -> modular/PostgreSQL, without automatic microservices.
6. Explicit services: API, local, short lifetime, architecture microservices -> services with separate local persistence.
7. Explicit AWS: API, short lifetime, cloud AWS -> PostgreSQL, since effective hosting precedes storage.
8. Explicit mobile microservices -> user input error and zero filesystem writes.
9. Static quality 0 -> browser persistence, no server dependencies or linter.
10. CLI quality 100 -> file persistence, rigorous test/coverage tools, meaningful boundary check.
11. Quality 24/25/49/50/79/80 -> correct adjacent tool tiers and package script differences.
12. Catalog storage threshold 20 changed to 30 -> a local 25 GB profile changes storage decision.
13. Name quick-app typed interactively -> q inserted, no cancellation.
14. Data Home -> zero; End -> 1,000,000 GB; middle -> sqrt(1,000,001)-1.
15. Two generators race for one name -> one complete target, one refusal, no overwritten files.
16. Foreign file introduced during failure cleanup -> foreign file remains and directory remains.
17. Existing empty directory/symlink -> refusal, unchanged destination.
18. Malformed JSON/profile/catalog/pack -> exit 2, parseable error, no output directory.
19. Pack file src and src/index.ts -> validation error before writes.
20. Pack project-maker.JSON -> reserved metadata error before writes.
21. Optional install failure -> complete starter remains and retry instruction appears.
22. PostgreSQL URL configured with missing driver -> fatal connection/setup error, no local database substitute.
23. Packed CLI run from another directory -> catalog still found.
24. Server restart -> prior task and completed status persist.
25. Deleting or completing missing task -> actual 404/nonzero result, no success lie.

## Validation evidence

Root checks cover types, lint, unit contracts, subprocess behavior and build.
Generator tests examine actual emitted files and execute generated behavior.
Generated-source assertions supplement, but cannot replace, runtime integration checks.
One starter per app and each server layout is installed, checked and built.
Quality extremes are verified by running their real scripts.
PostgreSQL runtime verification requires an available database and driver; absence is reported as unverified.
Mobile native runtime verification requires native tooling; web export/typecheck can still run.
Package verification uses npm pack and a copied/unpacked directory outside the source tree.
CLI terminal tests use real keyboard events plus reducer contracts.
Manual terminal inspection verifies legibility and review flow at multiple widths.

Browser integration must create, complete, delete and reload through the built full-stack server.
Static and mobile web persistence is checked across reloads when browser execution is available.
Unavailable browser execution is recorded explicitly rather than inferred from HTTP checks.

A pack recipe ID must exactly match the selected recipe before dry-run or generation.
Final path conflict checks and digests include expanded overlay files.

## Setup pipeline contracts (0.2)

Legacy v1 profiles/catalogs and the generateStarter text API remain compatible. The CLI uses version 2 frozen plans and completion manifests. Version 2 intents wrap the original profile with validated requirements and normalized feature dependencies. Policies are declarative and hashed into plans; they cannot supply execution hooks.

A plan embeds exact creator versions, SRI, template identity, package groups, runtime, layers, policies and literal pack contents. Its digest excludes only creation time and its own ID. Applying requires the matching generator version; replaying captured source requires no generator execution. Metadata-only previews are prospective, so upstream file lists appear only after materialization.

Source artifacts hash bytes, executable modes and portable paths. A separate installed artifact captures the npm v3 lock without changing the original source manifest. Binary files remain binary. project-maker.json is written last and is immutable. project-maker.state.json records later installation or managed source baselines.

Evidence is tied to plan, snapshot, artifact, lock, runtime, recipe, requirements, features, policies, packs, layer versions and verification suite. Passed stages require observed execution and exit zero; unavailable services never count as passed. A fresh metadata result never promotes itself. Promotion requires all mandatory stages for its scope, including browser and live database checks where applicable.

Filesystem imports reject linked files, unsafe paths, credential files and tool permission directories. Publication is exclusive; cleanup preserves foreign/changed paths. Creator staging is retained on ambiguous failure. These checks are filesystem guards, not an operating-system sandbox for third-party creator code.

Managed upgrades compare base/local/target file hashes, require explicit choices for conflicts, block framework/storage/topology/schema migrations, revalidate the reviewed preconditions, preserve backups and advance the sidecar baseline last. Multi-file application is journaled, not crash-atomic; an interrupted upgrade requires inspection and a new review.
