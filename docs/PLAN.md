# Project Maker MVP plan

Status: MVP implemented. Four planning review rounds and an implementation review are integrated. Validation covers all nine recipes and both storage options across the three server layouts; runtime limits are recorded in VALIDATION.md.

The proposed TypeScript + Ink interface follow-up is specified separately in [INK-WORKBENCH-PLAN.md](INK-WORKBENCH-PLAN.md). It preserves this release's engine contracts while expanding interactive inputs, frozen-plan review, observed progress and recovery. Its implementation tasks and review evidence are separate from the original completed MVP.

The [implementation handoff](HANDOFF.md) records the current starting point, task order, continuation prompt and verification requirements.

## Product promise

Turn project constraints into an understandable technology decision and a runnable starter.
One command opens a terminal workbench.
The user selects an application type and moves four sliders.
The recommendation updates immediately, including the reason for each major choice.
The user can adjust team size, architecture and hosting before generating.
The result includes functioning sample behavior, tools, tests, deployment guidance and an architecture decision record.

This is a curated product, not an AI chat wrapper.
The same profile and catalog produce the same recommendation and files.
No API keys are necessary.
The core generator works without network access.
Installing dependencies requires registry access or a complete local cache.

## Scope

Application types:

- `web`: full-stack browser application.
- `mobile`: Expo application for iOS, Android and web.
- `api`: HTTP JSON service.
- `static`: React website without a server database.
- `cli`: TypeScript command-line application.
- `extension`: WXT browser extension for Chrome, Edge and Firefox (Manifest V3).
- `desktop`: Tauri 2 desktop application with a Rust core and a TypeScript window.

Architecture vocabulary:

- `thin`: one deployment with a small direct application boundary.
- `modular`: one backend deployment with explicit domain modules and repository interfaces.
- `microservices`: separately runnable domain HTTP services, each owning its data, behind an API gateway.
- `client`: static/mobile client when server topology is irrelevant.

Hosting vocabulary:

- `local`: local development and portable container instructions.
- `managed`: managed frontend and managed PostgreSQL/container hosting guidance.
- `aws`: documented ECS/RDS/container path, without creating resources.

The MVP supports generator capabilities explicitly.
Unsupported forced combinations fail before writing files.
No silent fallback from microservices to a monolith.
Mobile uses a functioning local persistent example and gets a backend evolution guide.
Static websites use CDN guidance and no fake database.
CLIs use local persistence or pure functions as appropriate and no pretend cloud deployment.

## Non-goals

- Cloud provisioning, billing or automatic deployment.
- Automatically deciding authentication or compliance requirements.
- A catalog of every language or every framework.
- Guaranteed throughput based on customer count.
- Kubernetes by default.
- Automatically splitting services based on a large data slider.
- Downloading and executing arbitrary template scripts.
- Generating placeholder TODO implementations.

## Inputs and units

Schema version is `1`.
`name` is a lowercase npm-safe unscoped package name, 1–64 characters.
`app` is one supported application type.
`dataGB` is expected persisted application data in gigabytes, 0–1,000,000 inclusive.
`users` is expected monthly active customers, an integer 1–100,000,000 inclusive.
`lifetimeMonths` is expected maintenance horizon, 0.25–120 inclusive.
`quality` is an integer 0–100.
`teamSize` is an integer 1–1000.
`architecture` is `auto`, `thin`, `modular` or `microservices`.
`cloud` is `auto`, `local`, `managed` or `aws`.

Data uses `expm1(position * log1p(1_000_000))` for positions 0–1, including exact zero.
Customers use `round(exp(position * log(100_000_000)))`.
Lifetime uses `0.25 * exp(position * log(120 / 0.25))`.
Display rounded values without changing the underlying profile.
Data, customers and lifetime move 0.025 of the logarithmic slider range. Quality moves by five integer points; Home/End set exact endpoints. Team arrows select the next larger/smaller supported value without wrapping.
These logarithmic sliders cover orders of magnitude without an undefined zero endpoint.
Quality is linear because it represents a deliberately chosen tool tier.
Each slider displays physical units instead of an unexplained score.
The default profile is a web app, 10 GB, 1,000 customers, 12 months, quality 65, team size 2.
Defaults are hypotheses, not facts about the user's future application.
Flags accept physical values and reject malformed strings instead of truncating them.

## Tool tiers

Every generated project uses TypeScript, a working run/build script and at least one behavior test.
Quality 0–24 is `prototype`: no linter, minimal test and build workflow.
Quality 25–49 is `balanced`: ESLint and Prettier formatting/linting.
Quality 50–79 is `production`: stricter lint rules. Server environment validation, health checks and behavior tests remain present at every tier.
Quality 80–100 is `rigorous`: production tools plus pure-domain coverage thresholds and import boundary checks for every supported starter.

Quality changes installed tools, scripts and configurations.
The UI previews exactly what is added.
It never disables security-critical input validation for a low-quality profile.
Long lifetime increases recommendations for stable module boundaries and migration documentation.
Lifetime does not secretly override the chosen quality tier.

## Recommendation engine

The engine is a pure function of a validated profile and validated catalog.
The catalog provides versions, labels, thresholds, rationales and ordered declarative rules.
Rules can test allowed profile fields with bounded operators.
The rule language supports `eq`, `gte`, `lte` and `in`; no JavaScript evaluation.
Every matched rule emits a decision with a stable identifier, value, rationale and source URL.
All choices must resolve to built-in generator capability identifiers.
Alternative catalogs can change defaults, thresholds, framework labels and versions without changing source code.
They cannot claim that an unsupported framework is generated.
Template directories can replace built-in files through a separately validated declarative pack.

Architecture policy:

- Start thin for short-lived small applications.
- Choose modular for long-lived apps, larger teams or moderate/large data.
- Keep automatic server topology thin or modular: headcount cannot establish independent domain ownership.
- Offer microservices as an explicit choice; explain domain ownership and operational cost.
- Explicit overrides win if supported.
- High customers alone trigger a load-testing and capacity-planning note.

Storage policy:

- SQLite is a low-operations choice for a small single instance.
- PostgreSQL is chosen when data volume, durable lifetime or managed hosting makes shared managed persistence more useful.
- Static/client starters explain that backend storage is a future choice.
- Large data requests produce indexing, backups and measurement guidance; no invented sharding threshold.

Hosting policy:

- Short prototypes default local.
- Durable web/API applications default managed.
- AWS is an explicit preference and produces instructions, not infrastructure claims.
- SQLite server starters document single-instance local volume deployment.
- PostgreSQL starters include a working local Compose service and sample environment values.

## Technology grounding

The CLI uses TypeScript, Ink, React and Commander.
Ink supplies declarative terminal layout and input handling instead of a bespoke terminal renderer.
Commander supplies predictable flag errors, subcommands and help.
ESLint and Prettier provide independent linting and formatting, with TypeScript-aware rules.
Vitest tests pure policy, file generation, subprocess behavior and terminal input.
TypeScript uses strict mode and checked indexed access.
Build output is normal ESM JavaScript, usable without a TypeScript runtime.

Web/static starters use React and Vite, with Fastify for web backends.
Using the same frontend and backend primitives across web and API reduces maintenance and increases tested coverage.
The full-stack starter has a real UI interacting with persisted HTTP endpoints.
It is an opinionated SPA full-stack application; SSR can be a future separate recipe.
Mobile uses Expo and an SDK-matched React/React Native set, verified against Expo documentation.
SQL adapters use parameterized queries and an explicit repository contract.
PostgreSQL uses the `pg` driver.
SQLite uses the Node 24 built-in `node:sqlite` API.
This removes native build dependencies from small server starters.

Docs checked at planning time:

- Ink: https://github.com/vadimdemedes/ink
- Vite: https://vite.dev/guide/
- Fastify: https://fastify.dev/docs/latest/Guides/Getting-Started/
- ESLint: https://eslint.org/docs/latest/use/getting-started
- Prettier: https://prettier.io/docs/install
- Expo SDK compatibility: https://docs.expo.dev/versions/latest/
- Node SQLite: https://nodejs.org/api/sqlite.html

Versions are exact in the bundled catalog.
They are tested as a set and recorded with validation date.
The maintainer swaps the catalog after verifying upgrades, rather than allowing `latest` to change generated code unexpectedly.

## CLI commands

## Exact initial policy and capabilities

Initial policy values are editable preferences, not measured capacity boundaries.
Ordered rules use last matching assignment for a decision category.
Resolve hosting rules, then the hosting override, then topology rules/override, then storage rules.
Storage conditions see effective hosting/topology; phase rules cannot reference unresolved later phases.
Validate the final app/topology/storage/hosting tuple after all overrides.
Baseline topology is thin; lifetime >=24 months, teamSize >=5 or dataGB >=100 selects modular.
Baseline storage is SQLite; dataGB >=20, users >=10000, lifetimeMonths >=24 or nonlocal hosting selects PostgreSQL.
Baseline hosting is local; lifetimeMonths >=6 selects managed.
Automatic hosting resolves before storage so managed never recommends server SQLite.
Microservices always select PostgreSQL for deployed/managed usage; local SQLite is permitted per-service for smoke testing and single-instance development.
Static, mobile, CLI, extension and desktop ignore server storage/topology rules and explain their client/local persistence.
Explicit AWS for static/mobile/CLI/extension/desktop is unsupported; managed means CDN/EAS/npm/browser-store/signed-installer distribution respectively.
Explicit thin/modular/microservices for static/mobile/CLI/extension/desktop is unsupported.
The extension keeps state in the service worker and extension storage; the desktop app keeps state in a Rust core that owns one atomically replaced JSON file. Neither ships a server, sync, telemetry, auto-update or plugin system: these are named as "not included" in the generated guides.
Rust crate versions and the toolchain are pinned in the catalog like npm packages, but they are not resolved by the npm "fresh" channel.

| App       | Recipe IDs                          | Topology                   | Storage         | Hosting           |
| --------- | ----------------------------------- | -------------------------- | --------------- | ----------------- |
| web       | web-thin, web-modular, web-services | thin/modular/microservices | sqlite/postgres | local/managed/aws |
| api       | api-thin, api-modular, api-services | thin/modular/microservices | sqlite/postgres | local/managed/aws |
| static    | static-react                        | client                     | browser         | local/managed     |
| mobile    | mobile-expo                         | client                     | device          | local/managed     |
| cli       | cli-typescript                      | thin                       | file            | local/managed     |
| extension | extension-wxt                       | client                     | browser         | local/managed     |
| desktop   | desktop-tauri                       | client                     | file            | local/managed     |

SQLite production recommendations are limited to local hosting; PostgreSQL includes a documented local SQLite development mode.
Generator technology identity is immutable: catalogs can edit explanatory text but cannot relabel a React recipe as Svelte.
Catalog validation proves schema and supported capabilities, not arbitrary version compatibility; upgrades still require starter verification.

There is no exposed storage flag in the workbench initially; storage is a recommendation decision.
A custom catalog can change storage thresholds within these capabilities.
PostgreSQL Compose creates a database for a monolith and separate tasks/activity databases for services.
The versioned initial migration runs idempotently on startup before listening.
Startup migration failures fail the process with a useful error.
Compose databases have readiness healthchecks and documented `docker compose up -d --wait` startup.
Production migration ownership must be reviewed before adding migrations or multiple instances.

## CLI commands (continued)

`project-maker` opens the workbench when stdin and stdout are terminals.
Without a terminal it prints actionable help and exits without writing.
`project-maker new NAME` opens the workbench initialized with NAME.
`project-maker new NAME --yes` generates from explicit flags and documented defaults.
`project-maker recommend` prints a recommendation without writing a starter.
`project-maker recommend --json` writes only JSON to stdout.
`project-maker new NAME --dry-run --json` writes a file manifest and recommendation without mutating disk.
`project-maker presets` lists useful product-shaped profiles.
`project-maker catalog validate PATH` validates an alternative catalog.
`project-maker catalog export PATH` writes a copy of the bundled catalog using exclusive creation.
`project-maker doctor` reports runtime, target-directory and optional tool availability without installing anything.
`project-maker new NAME --profile PATH` imports a profile.
`project-maker new NAME --catalog PATH` selects a recommendation catalog.
`project-maker new NAME --template-pack PATH` uses a local declarative overlay.
`project-maker new NAME --install` runs npm install only after starter publication.
`project-maker new NAME --output PARENT` places NAME underneath PARENT.
`project-maker new NAME --preset weekend|startup|mobile|platform|library` applies a profile before flag overrides.

Flags override profile/preset fields explicitly.
No accidental Commander default values overwrite imported fields.
Machine-readable errors are `{error: {code, message, details?}}` on stderr.
Exit codes: 0 success; 1 operational error; 2 invalid user input; 130 interactive cancellation.

## Terminal workbench

The visual style is restrained: amber accent, cyan decisions, gray framing, ample spacing.
Header: PROJECT MAKER, short purpose and active preset/profile.
Left pane: name, app type, four sliders, team, architecture, hosting.
Right pane: live recipe, topology, storage, tooling and decision reasons.
Footer: keyboard help and generate/preview hint.
Use up/down or Tab to move between fields.
Use left/right to move sliders and cycle choices.
Use Home/End to jump to extremes.
Use Shift+arrows for larger slider changes if the terminal exposes the modifier.
Use Enter to advance fields; final action shows a review screen.
Generation requires the review screen's Generate selection.
Escape goes back; q and Ctrl+C cancel without writes.
When the name field is focused, q is a printable character; only Ctrl+C cancels directly.
Name entry has live validation.
Narrow terminals stack panes; decisions remain legible.
Plain help and recommendation output respect NO_COLOR.
The workbench does not run under redirected stdin or stdout.

## Generated-project behavior

All starters implement a small useful project tracker.
Web: a styled browser UI creates, lists and completes tasks through an HTTP API.
API: JSON task endpoints, health route, validation and persistence.
Static: a styled interactive local checklist with browser persistence.
Mobile: a touch-friendly checklist persisted using Expo FileSystem on native and localStorage on web.
CLI: add/list/done commands and JSON output with a local data file.

Thin server: repository, domain function, routes and main process in a small layout.
Modular server: tasks module, application boundary, infrastructure adapter and host entrypoint.
Microservices: tasks service and activity service behind a gateway.
Tasks and activity own separate databases or schemas with separate credentials.
The gateway uses request timeouts and explicit error propagation.
Activity failures must not lose task mutations.
A durable outbox is preferable; MVP can expose activity reads and accept explicit activity records as a separate workflow rather than pretend transactionality.
All services run locally with a supervised script and graceful shutdown.
The web development server proxies `/api` to the gateway/backend.
In production the backend or gateway serves the built SPA and API on one origin.
The generated `build` command creates browser assets and server JS; `start` runs that server.
Managed hosting instructions use a container host for full-stack web, and a CDN only for static sites.
No secret backend addresses are embedded in browser code.

Task endpoints:

- `GET /health` returns status only.
- `GET /api/tasks` lists persisted tasks.
- `POST /api/tasks` accepts `{title}` with trimmed length 1–200.
- `PATCH /api/tasks/:id` accepts `{completed}` boolean.
- `DELETE /api/tasks/:id` deletes a task and reports absence accurately.

Sample data must not masquerade as persisted user data.
Generated code must surface request failures visibly.
All interactive starters expose pending and empty states.
Each starter includes README, `.env.example` when relevant, `.gitignore`, TypeScript configuration and architecture decision record.
Every starter records input profile, catalog digest, recipe ID, selected versions and generated file digests.
No current timestamp is required for rendering, keeping generation deterministic.

## Generator transaction

Validate profile, catalog and template pack before filesystem mutation.
Render every file to memory first.
Reject absolute paths, traversal, null bytes, backslashes and case-folded duplicate paths.
Bound JSON input to 2 MiB before parsing; limit catalog to 100 rules, 10 conditions each.
Limit packs to 200 files and merged output to 500 files / 8 MiB, with 1 MiB per file.
Reject file/directory prefix conflicts such as `src` and `src/index.ts` across the final merged map.
Protect provenance/completion metadata case-insensitively.
Resolve target from a validated package name and parent directory.
Reject an existing destination, including symlinks and empty directories.
Require an existing parent directory; create the destination exclusively with mkdir.
Create nested directories exclusively and track their ownership.
Write files with exclusive mode and write the completion metadata manifest last.
This is a no-overwrite transaction, not atomic visibility: incomplete files are visible during generation.
On ordinary failure, unlink only files whose recorded identity still matches this operation.
Then remove owned directories using empty-only rmdir in reverse depth order.
Preserve unrelated files that appear during generation and report incomplete cleanup.
SIGKILL/power loss can leave an incomplete directory; inspect manually rather than automatically delete it.
Local hostile processes replacing paths during syscalls are outside the filesystem threat model.
Separate CLI processes racing for the same target must have one winner and one unchanged loser.
Never remove an existing project to recover.
Install failure leaves a complete starter and useful retry instructions.
Dry run does not create the parent directory or destination.
Catalogs never provide shell commands to execute.

## Replaceable template packs

A pack is JSON with schema version, recipe ID and a list of relative files containing literal UTF-8 content.
Pack overlays are deliberate local inputs.
Pack recipe IDs must exactly match the recommendation before dry-run or generation.
Only the tokens `{{projectName}}` and `{{projectTitle}}` are supported.
Unknown tokens fail validation.
Pack files can override generated source/config but cannot override the provenance metadata file.
Packs cannot contain executables/hooks as separate actions.
Dependencies remain normal package.json data.
The user is responsible for reviewing code in a third-party pack before explicitly installing it.
The default workflow has no remote packs.

## Maintainability boundaries

`src/domain/profile.ts`: schemas, defaults, parsing and physical units.
`src/domain/catalog.ts`: catalog schema, loading and capability validation.
`src/domain/recommend.ts`: pure rule evaluation and recommendation explanation.
`src/templates/`: file rendering by app/topology/storage/tooling.
`src/generator/`: manifest, pack validation, filesystem publication and installation.
`src/cli/`: Commander commands, diagnostics and serialization.
`src/ui/`: Ink components, field reducer and responsive workbench.
`catalog/default.json`: bundled opinionated policy and exact dependency versions.
`tests/`: policy contracts, hostile-input generation and subprocess/UI behavior.
`scripts/verify-starters.ts`: real generated starter installation/build/run verification.

The package exposes a small library API for recommendation and rendering in addition to the CLI.
Imports of the library do not start the CLI.
Catalog assets are shipped in npm package output.
Published-package tests use an unpacked tarball so source-tree-relative paths cannot hide missing assets.

## Implementation dependency graph

T01 Foundation -> T02 Profiles/catalog -> T03 Recommendation engine.
T02 -> T04 Template contracts.
T04 -> T05 Server templates and T06 Frontend/mobile/CLI templates.
T03 + T05 + T06 -> T07 Transactional generator.
T03 -> T08 Terminal workbench.
T07 + T08 -> T09 CLI integration.
T09 -> T10 Template packs and provenance verification.
T09 + T10 -> T11 Generated-starter integration matrix.
T11 -> T12 Docs, package verification and release readiness.

Each task must carry its own acceptance contract in beads.
Do not close a task for merely creating a file; verify the named behavior.

### T01 Foundation

Create npm package, strict TypeScript configuration, build scripts, ESLint and Prettier and Vitest.
Use ESM output and a portable executable CLI entrypoint.
The build must copy catalog assets.
Add a license and ignore build/cache output.
Acceptance: install succeeds using available registry/cache; compile, empty-test baseline and lint pass.
Unblocks: every source module.

### T02 Profiles and catalogs

Implement validated input model and safe JSON loading.
Catalog rules only mention allowed fields/operators/output values.
Validate exact package versions, source URLs, ranges and identifiers.
Reject duplicate rule IDs and undefined generator recipes.
Acceptance: default catalog valid; hostile/malformed catalogs and NaN profiles rejected; documented bounds accepted.
Unblocks: recommendations and templates.

### T03 Recommendation engine

Implement deterministic ordered decisions, override semantics and explicit capability errors.
Tool tiers must match emitted package scripts/dependencies.
Explain storage, topology, hosting and risk with source links.
Use numeric policy thresholds only as curated heuristics.
Acceptance: profiles at every threshold; high customers on a solo team; long lifetime; forced unsupported architecture; imported catalog changes a choice.
Unblocks: UI, generator and command output.

### T04 Template contracts

Define immutable file map, generation context and dependency-version access.
Common README/provenance/testing config rendered consistently.
Templates expose capabilities before rendering.
Acceptance: all supported recipe IDs mapped, unique safe paths, package name token replacement.
Unblocks: app implementations.

### T05 Server templates

Implement real SQLite/PostgreSQL task persistence, validation, health checks and parameterized queries.
PostgreSQL recipes include SQLite for frictionless local development; DATABASE_URL explicitly activates PostgreSQL.
The recommendation and README must expose both the production recommendation and local development fallback.
The pg driver is an optional dependency; activating DATABASE_URL without it fails with installation instructions.
SQLite must never silently replace a configured but unavailable PostgreSQL database.
Thin, modular and microservices layouts are physically different.
Microservices have separate ownership and bounded gateway requests.
Graceful shutdown closes database handles and child processes.
Acceptance: generated compile/test pass; HTTP CRUD survives a restart; bad titles and missing IDs return appropriate status; microservices services can run separately.
Unblocks: generator and full-stack UI.

### T06 Client and CLI templates

Implement polished web/static/mobile task interfaces and a useful CLI starter.
Web calls server endpoints, static uses localStorage, mobile uses Expo FileSystem, CLI uses local file persistence.
Generated tests exercise domain behavior without asserting implementation strings.
Acceptance: frontend build/typecheck; Expo export/typecheck; CLI commands and persistence; pending/error/empty UI states.
Unblocks: generator.

### T07 Transactional generator

Render before writing, reject existing destinations, create exclusively, write a valid complete manifest last and clean up only owned resources.
Dry-run returns a manifest without mutation.
Optional install uses spawn with argument arrays and no shell.
Acceptance: interruption/fault cleanup, racing target creation, symlink targets, nested paths, install failure and overwrite prevention.
Unblocks: new command.

### T08 Workbench

Implement actual keyboard sliders and live recommendation.
Separate pure field reducer from Ink rendering for meaningful input tests.
Show review screen and support back/cancel without writes.
Acceptance: logarithmic endpoints/midpoints, name editing, Tab/arrow navigation, responsive layout and cancellation.
Unblocks: interactive CLI.

### T09 CLI integration

Implement all subcommands, shared options, profile/preset precedence, JSON and exit codes.
Default non-terminal invocation is read-only help.
Errors go to stderr; JSON stdout remains parseable.
Acceptance: real subprocess flag errors, help, recommendation, dry-run and generated new project.
Unblocks: extensions and integration checks.

### T10 Packs and provenance

Validate local pack overlays, reserved file names and limits.
Record generator version, normalized profile, catalog digest, recipe, optional pack digest and sorted file checksums.
Digest UTF-8 bytes using SHA-256; normalize JSON using recursively sorted object keys before hashing catalogs/profiles/packs.
Exclude the provenance metadata itself from its file checksums to avoid a circular self-hash.
Reproduction requires retaining referenced catalog and pack contents and the matching generator version.
Acceptance: swapping source file works; unknown token/path traversal rejected; digest changes on content changes; packed CLI works outside source directory.
Unblocks: reproducible maintenance.

### T11 Real starter verification

Generate and verify every application type and each distinct server topology/storage branch.
Install dependencies, typecheck, run tests, build and run a real smoke flow.
Record exact commands and results; unavailable native tools are limitations.
Acceptance: every branch generated and checked where dependencies permit; results distinguish installation, typecheck, tests, build and runtime. Unavailable PostgreSQL/native/browser checks are unverified, never substituted by SQLite/source assertions. Include low/high quality and a custom catalog/pack.
Unblocks: release claim.

### T12 Docs and packaging

Write concise quickstart, slider units, supported recipe table, maintenance guide and actual validation results.
Include reusable profile examples and a generated starter ready for local use.
Inspect npm pack contents and run CLI from unpacked tarball.
Acceptance: a new reader can start CLI and a generated app without conversation context.

## Review protocol

Perform at least four substantive read-only review rounds.
Round 1: product coverage, topology and policy correctness.
Round 2: transaction safety, deterministic catalogs and pack extensibility.
Round 3: starter behavior, tooling fidelity and test oracle quality.
Round 4: self-containment, dependency graph and remaining structural contradictions.
After each round, integrate warranted changes and record the rationale in `docs/REVIEWS.md`.
Do not claim a particular external review model was used unless it actually was.
If round 4 still changes architecture, continue review until steady-state.
Use `br` to create and mutate task records and dependency edges.
Check graph for cycles before implementation.

## MVP completion gate

The CLI opens and keyboard sliders update a real recommendation.
At least all five app types generate and their normal checks pass.
Architecture choices alter runnable server topology.
Quality choices alter installed/configured tools.
Catalog changes are validated and affect recommendation outputs.
Template packs replace suggestions' generated files without editing core.
Dry-run and JSON are usable in scripts.
Existing paths are preserved.
Runnable example and documentation exist.
All meaningful checks are reported honestly.
