# Project Maker: fresh framework setup

Date: 2026-10-04. Status: the 0.2 setup pipeline is implemented. Vite, frozen plans, byte artifacts/replay, cache tools, scoped doctor, requirements/policies, client backends, recipe browsing and upgrade reviews are available. Expo upstream execution, SSR/auth/uploads and live PostgreSQL/browser/native integration gates remain open; preview status is explicit. See SETUP.md and VALIDATION.md for the actual command surface and evidence.

The next interface phase is planned in [INK-WORKBENCH-PLAN.md](INK-WORKBENCH-PLAN.md). Its U01–U12 tasks reuse the current engine, expose advanced controls and comparison, and add operation progress/recovery. They complement F13/F21/F23/F26 without treating outstanding live acceptance gates as passed; see the workbench task manifest for exact related issues.

## Recommendation

Make Project Maker a coordinator of supported framework generators. Let a framework's official CLI create its own base project; Project Maker should select the stack, add architecture and product features, apply a tooling tier, verify the result, and record enough information to reproduce it.

Start with adapters for create-vite and create-expo-app. Preserve the built-in Fastify/server and Commander generators until an upstream creator can satisfy their contracts. Add create-next-app as a separate SSR-capable recipe after the first adapters work. Framework identity must remain an implemented capability, never a catalog label.

Freshness needs two independent properties: current setup information and evidence that the resulting combination works. Resolve current metadata when requested, then freeze the result. The default should be the newest supported bundle that passed required checks; a fresh channel may try a newer supported candidate with visibly different verification status.

## Findings in the existing MVP

- `src/templates/index.ts` writes framework dependencies and commands directly. `src/templates/browser.ts` and `src/templates/mobile.ts` maintain Vite and Expo setup in source strings.
- `catalog/default.json` stores exact versions together. This makes today's generated projects predictable, but changing versions requires a maintainer to validate the set manually.
- `src/domain/catalog.ts` enumerates supported package keys and app/framework capabilities. A replacement catalog changes policies and pins; it does not implement another framework.
- `src/generator/generate.ts` already reserves a new destination exclusively, writes a completion manifest last, and preserves unrelated files during rollback. Keep these guarantees when importing CLI output.
- Profiles already include team size, hosting and architecture. The sliders cannot describe SSR requirements, online/offline behavior, request concurrency, workload shape or operational requirements.
- `scripts/verify-starters.ts` provides a useful existing matrix. The recorded MVP evidence distinguishes builds and SQLite execution from unavailable browser, native and live PostgreSQL checks.
- All 12 original implementation beads are closed. There were no open tasks to merge; this roadmap extends their delivered behavior.

## Current upstream evidence

Reviewed official documentation on 2026-10-04. These are documented capabilities, not locally executed upstream CLI tests.

| Source                                                                           | Relevant documented behavior                                                                                                                      | Design consequence                                                                                                                                                     |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Vite setup](https://vite.dev/guide/)                                            | create-vite accepts a project name, a named TypeScript template and `--no-interactive`.                                                           | The React/Vite base can come from the upstream creator. Node constraints and flags must be checked for each supported creator version.                                 |
| [create-expo-app](https://docs.expo.dev/more/create-expo/)                       | Named templates, `--yes`, `--no-install` and package-manager-specific setup are documented.                                                       | Use a TypeScript template and prevent application dependency installation until requested. Creator installation itself can require downloads; state that separately.   |
| [Expo CLI](https://docs.expo.dev/more/expo-cli/)                                 | `expo install --check` validates package compatibility; with `CI=1` it fails instead of offering an interactive repair. `--fix` changes packages. | Run immutable compatibility checks after opted-in installation; expose fixes as explicit mutations. Do not independently upgrade React Native, React and Expo modules. |
| [create-next-app](https://nextjs.org/docs/app/api-reference/cli/create-next-app) | TypeScript, linter, App Router, package manager, skipped install and disabled Git can be selected. `--yes` may reuse previous preferences.        | Add SSR as its own tested capability, with explicit arguments instead of trusting defaults or stored preferences.                                                      |
| [npm exec](https://docs.npmjs.com/cli/v11/commands/npm-exec/)                    | Explicit package versions can be executed; locally installed executables also enter PATH.                                                         | Resolve an exact creator in a tool-owned runner context and record its actual executable identity. A bare globally available command is not sufficient provenance.     |

Pinning a creator alone does not freeze its output: a creator can fetch templates, use floating dependency ranges, remember preferences or consult remote services. Reliable replay needs captured source files and a dependency lock, not just the command line.

## Thirty candidates and the winnowing

Assessment used the idea-wizard rubric: robustness, reliability, performance, intuitiveness, friendliness, ergonomics, usefulness, appeal, added value and practicality. These are engineering judgments, not measured user scores. Direct usefulness and implementation practicality received the most weight; dependencies that make other selected ideas reliable were retained.

| Candidate                                      | Outcome                                    | Reason and implementation consideration                                                                             |
| ---------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| I01 Official creator adapters                  | Rank 1                                     | Removes duplicated framework setup; small, versioned adapters still own flags and import contracts.                 |
| I02 Compatibility-aware freshness              | Rank 2                                     | Current package metadata alone cannot prove a working Expo/web/tooling combination.                                 |
| I03 Composable architecture and tooling layers | Rank 3                                     | Preserve upstream configuration while applying Project Maker's actual product value.                                |
| I04 Reviewable plan, frozen setup and replay   | Rank 4                                     | Makes changing upstream output understandable and repeatable.                                                       |
| I05 Live setup probes and promotion gate       | Rank 5                                     | Detects broken flags and setup drift before claiming a recipe works.                                                |
| I06 Recipe-aware doctor                        | Rank 6                                     | Diagnose runtime versions, native SDKs and required local tooling before a slow failure.                            |
| I07 Workload and product requirements          | Rank 7                                     | Select SSR, offline storage and architecture from needs beyond monthly customer count.                              |
| I08 Optional feature modules                   | Rank 8                                     | Auth, jobs, uploads and backend connectivity make starters useful; each needs real behavior and its own checks.     |
| I09 Team policy packs                          | Rank 9                                     | Keep recommendations familiar and govern allowed stacks without forking the engine.                                 |
| I10 Compare useful alternatives                | Rank 10                                    | Explain why the recommended stack fits and which tradeoff would justify another.                                    |
| I11 Local service orchestration                | Rank 11                                    | Make PostgreSQL and a worker genuinely runnable locally with one explicit command.                                  |
| I12 Managed starter upgrades                   | Rank 12                                    | Long-lived projects need reviewed updates that preserve their own edits.                                            |
| I13 Deployment-specific handoff                | Rank 13                                    | Replace generic cloud advice with supported build/run/storage requirements and dated links.                         |
| I14 Version-matched maintainer/agent context   | Rank 14                                    | Give future maintainers commands and documentation that match the generated stack.                                  |
| I15 Recipe explorer and evidence status        | Rank 15                                    | Make supported combinations and verified/unverified behavior visible before generation.                             |
| I16 npm/pnpm/Bun/Yarn choice                   | Fold into I06; implementation deferred     | Useful, but each manager multiplies lock and install cases. First wave supports npm end to end.                     |
| I17 Go/Rust/Python creators                    | Defer until adapter contract is proven     | Valuable coverage expansion; new languages need independent runtime and quality implementations.                    |
| I18 Accessibility/compliance starter presets   | Defer                                      | Needs explicit product requirements and specialized acceptance beyond a higher tooling slider.                      |
| I19 Build/artifact caching                     | Fold narrow source-artifact cache into I04 | Cache frozen inputs first; cross-platform native/build-output caches need separate validity rules.                  |
| I20 Interrupted setup resume                   | Defer                                      | Existing refusal/inspection is safer until child-process ownership and replay are proven.                           |
| I21 Bring-your-own creator command             | Defer                                      | Arbitrary catalog commands would break the declarative policy boundary; use reviewed code adapters.                 |
| I22 Generated load-test experiments            | Defer                                      | Useful after workload inputs exist; generated benchmark results cannot stand in for production capacity.            |
| I23 Live dollar cost calculator                | Defer                                      | Requires current regional prices, utilization, traffic and operator assumptions; start with explained cost drivers. |
| I24 One-command cloud provisioning             | Defer                                      | Accounts, credentials and external side effects belong in a separately requested product scope.                     |
| I25 CI workflow recipes                        | Defer                                      | Local setup freshness checks do not require a CI system; optional pipeline recipes can follow.                      |
| I26 Automatically learned personal preferences | Fold explicit preferences into I09         | Reproducible policy files are more understandable than hidden behavior.                                             |
| I27 Browser GUI for stack selection            | Defer                                      | Keyboard workbench improvements deliver the current CLI goal with less duplication.                                 |
| I28 AI-generated stack recommendations         | Defer                                      | A curated explainable engine already solves selection without credentials or variable answers.                      |
| I29 Public executable adapter marketplace      | Defer                                      | A few reviewed adapters are enough to establish compatibility and maintenance requirements.                         |
| I30 Remote team-catalog synchronization        | Defer                                      | Local versioned policy packs already solve sharing; remote fetch introduces another mutable dependency.             |

## The five highest-value improvements

### 1. Official creator adapters

Introduce a small code adapter for each supported upstream creator, with capability metadata, exact package identity, noninteractive arguments, expected outputs and validation commands. First support create-vite for the browser base and create-expo-app for mobile. The current Fastify layouts remain Project Maker layers around the browser base; API and CLI recipes remain built in.

This cuts maintenance where framework authors already do the work. It also makes adding Next.js or another stack an adapter and verification change rather than a growing collection of framework source strings. Adapters are maintained executable code; catalogs select adapter IDs and policy values, never shell commands.

An existing local creator may be reused only if its identity and exact version match the frozen plan. Do not choose a different setup because an arbitrary global executable happens to exist. Stage output privately and import it through the existing exclusive file writer. A working directory is not a security sandbox for upstream code.

### 2. Compatibility-aware freshness

Add a resolver that distinguishes discovery time, supported versions, dependency compatibility and actual verification. Maintain an immutable last-verified snapshot and an explicitly selected fresh channel. Use bounded metadata requests and a cache; moving sliders remains local and immediate.

Resolve related versions as groups: Expo/React Native/React/modules, React/React DOM/types, Vite/plugin/runtime and Vitest/coverage. Respect Node requirements, peer constraints, unsupported major releases and deprecation information. Catalog updates become candidates until the required setup matrix passes. A new major can be discovered without being supported.

After opted-in installation, use framework checks such as `CI=1 expo install --check`. Never claim that semver metadata alone proves runtime compatibility. Show the checked date, exact versions and missing verification. This directly addresses staleness without turning every new project into an uncontrolled upgrade experiment.

### 3. Composable layers

Replace a giant template replacement with an ordered pipeline: upstream base, Project Maker domain/architecture, optional features, tooling tier, then the existing user literal pack. Base-owned bundler/native configuration survives unless a layer explicitly declares a supported transformation.

Give each layer typed capabilities, requirements and owned paths. Merge dependency intent semantically; incompatible versions or two competing config owners produce a clear conflict. JSON configuration can use structured operations. Source changes use supported syntax-aware edits or narrowly owned files; broad text replacements are unsuitable for mutable upstream code.

The quality slider still adds or removes tooling, while meaningful behavior tests and critical validation remain present at every tier. This boundary makes suggestions and optional modules replaceable without teaching the recommendation engine how to rewrite every framework.

### 4. Frozen setup plans and replay

Let users review the recommendation, chosen creator/template, downloads, proposed files, tooling and expected checks before applying a plan. Record profile/policy digests, resolver snapshot, adapter versions, exact command arguments and side effects. A metadata-only plan does not execute generators; until materialization, its file preview is prospective.

Materialize a plan by executing the frozen creator in a tool-owned staging area, composing layers and capturing the final source artifact. Publish that source exclusively with its completion manifest last, then optionally install and verify it. If installed, capture the lockfile and compatibility/check results in separate reserved evidence records. A source-ready artifact and an installed-verified artifact are distinct states. Installation failure preserves the published source.

Replay writes captured bytes through exclusive destination creation instead of rerunning a possibly nondeterministic creator. Promise byte equality only for captured source and lock files with the same inputs, excluding timestamps and target location; do not promise reproducible native binaries. Offline creation clearly requires retained artifacts and, for installation, all dependency cache entries.

### 5. Live probes before promotion

Extend the existing starter verifier to exercise actual upstream creators and user-visible flows. Test the frozen verified bundle and separately test newly resolved candidates. Capture install, immutable compatibility checks, lint/typecheck/tests, build and runtime smoke as separate stages.

For a web recipe, open the real app, create/complete/delete a task and reload it. Check actual PostgreSQL when advertised; SQLite success cannot prove that adapter. For mobile, Expo web export and a native simulator/device run have separate statuses. Creator flag changes or layer conflicts must fail the candidate, leaving the last verified snapshot untouched.

Make refresh/probe/promote runnable locally, with structured sanitized logs and retained failed artifacts. Scheduling and CI are optional follow-up choices. Automatic discovery must never automatically publish or silently replace the known working recipe.

## The next ten improvements

| Rank | Feature                     | User value and first implementation                                                                                                                                                                                                                                      |
| ---- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 6    | Recipe-aware doctor         | Show selected recipe requirements, detected tool versions, writable destination and precise repair steps. Probe only supported read-only commands; no login, install or cloud action.                                                                                    |
| 7    | Better requirement inputs   | Add optional SSR/SEO, offline/sync, workload shape, peak concurrency, reliability, budget band and team experience. Version profiles with explicit v1 conversion; retain the four sliders and keep tool quality separate from product reliability.                       |
| 8    | Feature modules             | Add a typed feature graph, a separate Next.js/SSR recipe, and opt-in auth, persistent jobs and uploads. Each module includes actual routes/UI, persistence, tests, prerequisite conflicts and local instructions. No fake integration or default credential requirement. |
| 9    | Team policy packs           | Constrain supported frameworks, release channels and minimum tooling; prefer familiar stacks. Compose local policies deterministically and explain which rule won.                                                                                                       |
| 10   | Alternatives                | Compare at most three implemented recipes on fit, cost drivers, operational burden, ecosystem needs and current verification. Expose reasons instead of fabricated confidence percentages.                                                                               |
| 11   | Local service orchestration | First manage only the generated project's PostgreSQL Compose service. Report daemon readiness, ports and persistence. Stop only project-owned services; retain data unless a separate explicit removal is requested.                                                     |
| 12   | Starter upgrades            | Detect managed-file changes, produce a three-way diff and stage a compatible update. Edited files conflict visibly; migrations and application data changes require their own explicit operation.                                                                        |
| 13   | Deployment handoff          | Generate provider-specific build/run/storage/environment requirements with dated official sources. Selection can be informed by installed provider CLIs; generating a guide never signs in or deploys.                                                                   |
| 14   | Maintainer/agent context    | Preserve safe upstream context and add matching versioned documentation, project commands and boundaries. Do not import tool permission settings or execute generated instructions.                                                                                      |
| 15   | Recipe explorer             | List runnable capabilities and test evidence; show discovery age, supported runtime and native/browser/database statuses. Unsupported combinations fail before any external command.                                                                                     |

## Implemented flow and commands

These commands are available; later preview feature limitations are described in SETUP.md.

```mermaid
flowchart LR
  P[Profile and policy] --> R[Pure recommendation]
  R --> S[Resolve supported versions]
  S --> N[Review frozen plan]
  N --> C[Run creator in staging]
  C --> L[Compose and capture files]
  L --> G[Exclusive publication]
  G --> V[Opt-in install and verify]
  V --> E[Capture lock and evidence]
```

Suggested surface:

```text
pmake plan my-app --channel verified --out setup-plan.json
pmake plan my-app --channel fresh --out setup-plan.json
pmake apply setup-plan.json                 # creator execution, source publication
pmake apply setup-plan.json --install --verify
pmake artifact replay ARTIFACT_ID copy-name --output ../copies
pmake catalog refresh --out candidate.json   # discovery; no automatic activation
pmake catalog probe candidate-plan.json          # explicit execution and logs
pmake catalog promote candidate.json evidence.json # requires matching required evidence
pmake doctor --plan setup-plan.json
pmake recipes list --json
```

`new` remains the convenient workbench/flags entry point. It uses the same planner and review contract. Network discovery and creator execution are explicit modes; the existing built-in offline behavior remains available.

## Implementation boundaries

1. Keep recommendation pure. Resolver network calls happen after selection or explicit refresh, not on arrow-key events.
2. Keep policy declarative. A code registry owns commands and supported creator versions; imported catalogs and literal packs cannot supply executable hooks.
3. Resolve exact inputs once. Apply never silently reruns resolution or switches to another creator, framework, template or policy. Unsupported versions produce a useful error.
4. Use argument arrays, fixed package identities, a verified executable path, bounded output/timeouts and child shutdown. Disable supported upstream telemetry, installation, Git and preference side effects. A trusted subprocess is still executable third-party code.
5. Distinguish metadata lookup, creator/package download, application installation, verification and cloud actions. Application installation stays opt-in; cloud actions are outside this scope.
6. Import only bounded regular files and supported assets. Reject symlinks, hardlinks, path traversal, case collisions, device paths and reserved metadata; omit `.git`, `node_modules`, credential files and tool permission settings. Preserve safe AGENTS prose through a dedicated layer.
7. Add binary artifact entries while preserving existing text/literal-pack APIs. Hash bytes, not an accidental UTF-8 conversion of image/font assets.
8. Preserve exclusive final creation and manifest-last completion. No overwrite or recursive failure cleanup. Remove only paths whose ownership is known; retain ambiguous child-created or foreign paths for inspection. Keep staging failure separate from published-project install failure.
9. Source completion does not imply installation or verification. Keep the immutable source manifest separate from post-publication lock/check records and reserve their paths against packs. Record each state and result without pretending a failing install erased a working source artifact.
10. Cache evidence by all relevant inputs: creator/template identity, adapter/layer/policy digests, runtime/platform, package manager, dependency lock and verification suite version. A changed tuple invalidates promotion evidence.
11. Do not infer production capacity or uptime from customer sliders. Baseline behavior/input checks stay present at low tooling tiers.
12. Preserve existing library exports, v1 profiles/catalogs, nine recipes, literal packs, JSON stream discipline, exit statuses and filesystem protections. Introduce versioned new schemas instead of silently changing their meaning.

## Delivery order and task tracking

First ship one Vite vertical slice, then Expo, with the same runner/resolver/import/replay contracts. F01–F12 describe the first release; they include tests and release documentation. F13–F28 are the complementary roadmap, with priorities indicating sequencing. Auth/jobs/uploads and managed upgrades follow the verified core rather than blocking its first release.

Each bead contains background, implementation boundaries, dependencies, acceptance, unit/integration checks and logging requirements. All changes to beads use `br`; parent-child links group work and never act as unfinished prerequisite epics. Existing MVP beads stay closed. The ID mapping is in [ROADMAP-TASKS.json](ROADMAP-TASKS.json).

Four planning refinement passes are complete. Each pass reread AGENTS.md and reviewed all task descriptions; changes used only `br` for bead mutations. These are planning checks, not implemented setup/runtime evidence.

| Pass                             | Concrete corrections                                                                                                                                                                                         |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1: Architecture and lifecycle    | Separated frozen direct versions from later transitive locks; made source completion immutable; kept post-publication installation/evidence separate; made metadata-only file previews prospective.          |
| 2: Dependencies and ownership    | Moved the generic F08 importer/publisher before F05/F06 adapters to remove a behavioral dependency deadlock. Clarified ambiguous subprocess-output cleanup and local service/data ownership.                 |
| 3: Tests and evidence            | Required independent runtime oracles, deliberately broken candidates, real auth/worker/upload flows and byte comparisons for preserved user data. Candidate policy cannot weaken mandatory promotion checks. |
| 4: User flow and maintainability | Kept first run centered on four sliders, limited the first release to F01–F12, clarified stale/offline/platform evidence and added F08 as an explicit Next.js prerequisite.                                  |

Implementation now lives in src/setup, src/domain/intent.ts, src/domain/policy.ts, src/templates/features.ts and the adapter template modules. Task status is recorded through br and mirrored in ROADMAP-TASKS.json. A remaining open bead can represent missing acceptance/runtime evidence despite source implementation; it is not closed merely because a command exists. Parent epics remain open while those gates remain.
