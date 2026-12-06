# Project Maker

**Move four sliders. Get an explained stack and a working project.**

Project Maker is a terminal workbench for choosing a practical starting point: a weekend experiment, a maintained product, a mobile companion, an API, or an explicitly chosen service platform. Recommendations live in an editable catalog. Generated projects contain real task workflows, persistence, tests, build commands, and an architecture record.

## Start

Requires **Node.js 24+** and npm. From this source checkout:

```sh
npm ci
npm run dev
```

After `npm pack`, a local tarball can be installed with `npm install --global ./project-maker-0.2.0.tgz`. Run `project-maker` or its shorter alias `pmake` to open the same workbench.

The workbench shows the stack as you change persisted data, monthly customers, expected lifetime, and tooling quality. Application type, team size, architecture, and hosting are adjustable too.

- **↑ / ↓ / Tab** selects a field; **← / →** adjusts it.
- **Home / End** sets a slider's endpoints; typing digits on a slider enters an exact value.
- Select the project name to type; **Ctrl+U** clears it.
- **[ / ]** move between screens: _Advanced_ (product and workload requirements, backend/auth/jobs/uploads), _Setup_ (adapter, channel, install/verify, folders, loaded catalogs and policies), _Compare_ (up to three viable layouts, prose only), _Recipes_ (what a recipe supports and which local evidence applies to your exact project) and _Inspect_ (below).
- **p** opens review. Review resolves your choices once, shows the frozen plan, and **Create** (which never has focus first) applies exactly that plan, with observed progress, scrollable sanitized output and a result that keeps source, install and verification status separate. **Esc** goes back.
- **q** cancels, or becomes text when editing a name or path. **Ctrl+C** cancels a running operation at a safe point (twice to stop its child processes immediately).

`--ui auto|ink|plain` chooses the surface (`ink` needs a raw-mode terminal and conflicts with `--yes`, `--dry-run` and `--json`; `plain` never prompts) and `--screen-reader` renders linear text. See [Setup](docs/SETUP.md#interactive-workbench).

No files are written before Create. Existing destinations are always preserved. Downloading an official creator and installing your application's dependencies are separate, disclosed steps; installation is off unless you choose it, and `--verify` includes it. Browser, native and live-database stages that cannot run here are shown as not verified, never as passed.

## Generate from flags

```sh
# Small full-stack app, real local SQLite, minimal tooling
npm run dev -- new quick-idea --preset weekend --yes
cd quick-idea
npm install
npm run dev
```

The generated README gives its run, check, build, persistence, and deployment instructions. `--install` optionally runs npm after generation.

```sh
# Preview a durable product with stronger tooling
npm run dev -- new launchpad --preset startup --quality 90 --dry-run

# Expo mobile application
npm run dev -- new pocket --app mobile --yes

# Deliberately choose independent services and AWS guidance
npm run dev -- new platform --preset platform --yes

# Explain decisions without generating
npm run dev -- recommend --data-gb 50 --users 10000 --lifetime 36
```

For clean machine output, build and invoke the executable directly:

```sh
npm run build
node dist/cli/main.js recommend --preset startup --json
node dist/cli/main.js new service --app api --yes --json
node dist/cli/main.js new service --app api --dry-run --json
```

`--json` creation requires `--yes` or `--dry-run`. Errors are JSON on stderr, success is JSON on stdout. Exit codes: `0` success, `1` operational failure, `2` invalid input, `130` cancellation. Running without a terminal prints help instead of creating a project.

## What it generates

| Application    | Stack                            | Available layouts                              | Working sample                                      |
| -------------- | -------------------------------- | ---------------------------------------------- | --------------------------------------------------- |
| Full-stack web | React, Vite, Fastify, TypeScript | Thin monolith, modular monolith, microservices | Responsive task dashboard and persistent API        |
| HTTP API       | Fastify, TypeScript              | Thin monolith, modular monolith, microservices | Validated CRUD, health route, persistent database   |
| Mobile         | Expo, React Native, TypeScript   | Client application                             | Task UI, device snapshots, browser persistence      |
| Static website | React, Vite, TypeScript          | Client application                             | Responsive dashboard with localStorage persistence  |
| CLI            | Commander, TypeScript            | Small local tool                               | Add, list, complete, remove; durable files and JSON |
| Browser ext.   | WXT, TypeScript, Valibot         | Client application                             | Popup tasks, validated messaging, versioned storage |
| Desktop        | Tauri 2, Rust, TypeScript        | Client application                             | Task window, UI-free Rust core, atomic JSON file    |

There are eleven built-in recipes, plus a Next.js SSR adapter in preview. The browser extension (Chrome, Edge and Firefox from one WXT codebase) and the Rust desktop app (Tauri 2 with a UI-free Rust core) follow the same rules as the other client starters: no server topology, no fake database, and no capacity claim. The desktop starter needs the Rust toolchain; Project Maker generates its source and checks its frontend, but does not compile Rust (see docs/VALIDATION.md). Server projects run locally with SQLite. PostgreSQL recommendations include an adapter, an optional pinned driver, separate Compose databases where needed, and activation instructions. Production PostgreSQL recipes require database URLs; a configured connection never falls back to SQLite.

Microservices give tasks and an independent activity journal their own persistence, with a gateway and process supervisor. Headcount and customer count alone never select microservices automatically. Shared transactional events require a later outbox implementation.

Managed and AWS choices generate portable code, containers where applicable, and deployment guidance. Resource provisioning is a separate operation.

## Dynamic setup and repeatable output

```sh
# Use the official Vite creator, then add architecture and quality layers
npm run dev -- new fresh-web --app web --channel fresh --setup vite --yes --verify

# Freeze once; review exact versions, features, and side effects before applying
node dist/cli/main.js plan dashboard --channel fresh --out setup-plan.json
node dist/cli/main.js apply setup-plan.json --install --verify

# Share data across clients through a generated backend workspace
node dist/cli/main.js new shared-site --app static --sharing shared --yes

node dist/cli/main.js recipes list
node dist/cli/main.js compare --preset startup --json
node dist/cli/main.js doctor --plan setup-plan.json
```

Upstream creators run with exact package identities and integrity checks in a private staging directory. Framework configuration is retained and composed with code-owned layers. Application dependency installation is opt-in; `--verify` includes installation.

The default channel uses matching promoted evidence when available and otherwise bundled source. `--channel fresh` requests current compatible candidates within reviewed ranges, never silently selects unsupported major versions, and labels candidates unverified. `--offline` requires the relevant metadata/creator/dependency caches; captured artifacts replay without a creator or registry.

Optional requirements cover SSR, sharing, online/device-local use, workload shape, concurrency, budget, experience and reliability. Team policies constrain adapters/channels, minimum quality and exact versions. Backend workspaces have passed install/check/build/runtime probes. Next.js, auth and uploads are **preview integrations** pending real dependency/service/browser validation in a connected environment. Jobs pass source checks; live queue behavior remains unverified here. Native auth and offline shared sync fail before setup.

[Setup, features and cache commands](docs/SETUP.md) · [Reviewing starter upgrades](docs/UPGRADES.md) · [Actual validation](docs/VALIDATION.md)

The TypeScript + Ink workbench described above is implemented in this checkout; its design is in the [workbench plan](docs/INK-WORKBENCH-PLAN.md), [contracts](docs/INK-WORKBENCH-CONTRACTS.md) and [task graph](docs/INK-WORKBENCH-TASKS.json). The version stays 0.2.0 until its release validation, recorded in [VALIDATION.md](docs/VALIDATION.md), is complete.

## History, retry and recovery

Every create, replay, export and upgrade is recorded under the cache's `runs/` folder. Nothing below runs the creator again or removes anything on its own.

```sh
node dist/cli/main.js runs list                       # recorded operations (read-only)
node dist/cli/main.js runs show <runId>               # what the record says and what is on disk now
node dist/cli/main.js runs retry <runId> --install    # or --verify; only for a proven, unchanged source
node dist/cli/main.js runs release-lock <runId> --project <path> --yes
```

A retry re-runs only dependency installation and checks. It requires a completed source whose files, completion manifest and managed state still match what was recorded. With a captured lock it runs `npm ci`; with none it runs `npm install`, which resolves transitive dependencies anew, and only when no `package-lock.json` exists (a lock this tool did not capture blocks the retry and is never deleted). A crash before the manifest was written, an incomplete destination, a corrupt record, an older generator or an edited source is refused with a reason code. `release-lock` removes a lock only with same-host proof that its owner is gone; otherwise replay the artifact into a new folder. Journals and the cache are inspectable history, not crash-atomic transactions, and an OS temporary cache can disappear.

The **Inspect** screen reads the same history, runs the doctor on request (required and optional tools are separate; native execution is never performed), lists cached artifacts with their lock status and the evidence that applies to each, previews captured files, and reviews export and replay (both refuse existing paths). It can also review a managed source upgrade, show base, local and target hashes and previews, rebuild the review when you keep a local file, and apply it under the same project lock; see [Reviewing starter upgrades](docs/UPGRADES.md). An interrupted upgrade keeps its backups and progress record for manual recovery; nothing is rolled back.

## Slider meaning

| Input           | Range           | Interpretation                                                                    |
| --------------- | --------------- | --------------------------------------------------------------------------------- |
| Persisted data  | 0–1,000,000 GB  | Expected stored application data; decimal GB, logarithmic slider with a true zero |
| Customers       | 1–100,000,000   | Monthly active customers, logarithmic slider                                      |
| Lifetime        | 0.25–120 months | Approximately one week through ten years, logarithmic slider                      |
| Tooling quality | 0–100           | Which checks and development tools to include, in steps of five                   |

Data, customer, and lifetime arrows move 2.5% of their logarithmic range. Flags accept exact values. Team size supports 1–1,000 people.

The bundled policy prefers modules for a long maintenance horizon, larger teams, or large data. It prefers PostgreSQL for nonlocal server hosting or growing persistence needs. These thresholds are editable preferences. They do not predict throughput or prove capacity.

## Quality changes the actual project

| Quality | Tier       | Included tooling                                                 |
| ------- | ---------- | ---------------------------------------------------------------- |
| 0–24    | Prototype  | Strict TypeScript, Vitest behavior tests, build/run scripts      |
| 25–49   | Balanced   | Above, plus ESLint and Prettier                                  |
| 50–79   | Production | Above, plus stricter TypeScript lint rules                       |
| 80–100  | Rigorous   | Above, plus domain coverage gates and an import boundary checker |

Server validation, persistence, and health checks stay present at every tier. “Production” names a tooling tier; the demo still needs product-specific authentication and operating practices before public deployment. Frozen snapshots record exact direct versions. The fresh channel discovers supported stable candidates; installation captures a transitive npm lock. Metadata freshness and execution evidence are reported separately.

## Swap the recommendations

```sh
node dist/cli/main.js catalog export my-stack.json
# Edit thresholds, defaults, presets, reasons, sources, or package versions.
node dist/cli/main.js catalog validate my-stack.json
node dist/cli/main.js recommend --catalog my-stack.json --json
node dist/cli/main.js new my-product --catalog my-stack.json --yes
```

Hosting resolves first, followed by topology and storage. Within a phase the last matching rule wins. Explicit hosting and architecture flags override their respective phases. Unsupported combinations fail with a useful error before generation.

Catalogs select supported implementations. Adding another framework or language requires a renderer and verification; changing a label cannot claim an unimplemented stack. Template packs can replace or add literal files for an existing recipe without editing the CLI:

```sh
node dist/cli/main.js new team-app --preset startup --yes \
  --template-pack examples/packs/team-web.json
```

Packs are bounded JSON, accept `{{projectName}}` and `{{projectTitle}}`, must match the selected recipe, and cannot replace completion metadata or escape the project directory. Treat third-party pack code as code you intend to run when installing it.

Profiles are reusable JSON. Precedence is catalog defaults → preset → imported profile → flags → positional name.

```sh
node dist/cli/main.js new my-api --profile examples/profiles/durable-api.json --yes
node dist/cli/main.js new my-app --save-profile chosen.json
```

## Try the included starter

```sh
cd examples/launchpad
npm install
npm run dev
```

Launchpad is a generated full-stack dashboard with SQLite and the production tooling tier. Its source and manifest are included so the output is reviewable immediately.

## Maintain and verify

```sh
npm run check                # Types, lint, CLI/policy/generator/UI tests, build
npm run format:check
npm run verify:starters      # Install, check, and build every recipe (Rust is reported unavailable when cargo is missing)
npm run verify:package       # Install the tarball elsewhere; exercise custom catalog/pack and CLI CRUD
npm run verify:terminal      # Drive the built CLI on a real pseudo-terminal (see scripts/terminal-tests/README.md)
node dist/cli/main.js doctor
npm pack                    # Local distributable, with both project-maker and pmake bins
```

`verify:starters` supports `--only <case>`, `--offline`, and `--cache <path>`. It writes detailed results and command logs under `.verification/`. Upgrades should run this matrix, then real PostgreSQL, browser, and native-device checks in an environment that supports them.

- [`catalog/default.json`](catalog/default.json): policy, presets, reasons, pinned versions.
- [`src/domain`](src/domain): validation and pure recommendation logic.
- [`src/templates`](src/templates): app renderers and shared tooling.
- [`src/generator`](src/generator): pack validation, provenance, exclusive writes and cleanup.
- [`src/ui`](src/ui): terminal controls and responsive workbench.
- [`docs/VALIDATION.md`](docs/VALIDATION.md): actual results and remaining runtime limitations.
- [`docs/PLAN.md`](docs/PLAN.md): reviewed design, contracts, task dependencies; `.beads/` tracks completion.
- [`docs/ROADMAP.md`](docs/ROADMAP.md): delivered changes and remaining verification gates.

Generation reserves a new directory, writes files, then writes `project-maker.json` last with input/catalog identity and file hashes. Files can be visible while generation runs. On ordinary failure it removes only owned files and empty owned directories; foreign files remain. A process crash can leave incomplete output, which must be inspected before retrying. Installation failure preserves the starter.

Project Maker has no telemetry, remote catalog execution, or cloud account requirement. The sample application has no claimed capacity benchmark. Mobile/static persistence is local by default; --sharing shared selects the implemented backend module. Offline shared synchronization is rejected. See each generated README for its operating limits.
