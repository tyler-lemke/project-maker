# Fresh setup, frozen output

Requires Node.js 24+ and npm. Run `npm ci` once in this checkout. `npm run dev` opens the four-slider workbench; `npm run dev -- new app --yes` generates from flags. For scriptable output, build with `npm run build` and use `node dist/cli/main.js` in place of `pmake` below. Installing the local tarball provides `pmake` and `project-maker`.

## Creators and versions

```sh
pmake new my-site --app static --setup vite --channel fresh --yes --verify
pmake new pocket --app mobile --setup expo --channel fresh --yes
pmake plan my-project --channel fresh --out plan.json
pmake apply plan.json --install --verify
```

`plan` discovers/freezes inputs and never executes a creator. `apply` runs the frozen creator, composes layers, captures source and exclusively publishes a new destination. A plan cannot override its frozen inputs during apply. `--install` installs application dependencies; `--verify` installs and executes applicable checks. Existing destinations are refused even when incomplete. Errors retain published source and diagnostic evidence.

Adapters: `builtin` supports the original nine recipes; `vite` supports web/static; `expo` supports mobile; `next` supports SSR web with thin/modular ownership. Vite's real creator and composed output have been exercised locally. Expo creator/template execution and Next setup need a connected validation run; the built-in Expo starter has passed its checks and web export.

`--channel verified` is the default. It uses evidence matching the policy, runtime and complete feature scope, otherwise the bundled source/pins. `--channel fresh` selects stable, nondeprecated versions within reviewed ranges, validates Node/peer constraints and freezes coupled groups such as Expo's SDK modules and Vitest/coverage. Fresh results remain candidates. Supported ranges live in src/setup/registry.ts and src/setup/resolver.ts; a new major requires reviewed code and tests.

```sh
pmake catalog refresh --setup vite --out candidate.json
pmake plan app --setup vite --snapshot candidate.json --out candidate-plan.json
pmake catalog probe candidate-plan.json --output ./scratch
pmake catalog promote candidate.json /path/from/result/evidencePath/evidence.json
```

The output parent must already exist. Discovery dates and execution evidence are separate. Probe results can include unavailable browser, native or database stages; these prevent promotion for applicable scopes. Automatic browser/native execution is not provided in this release; those checks require an external environment and a separately retained matching evidence record. Promotion is an explicit trust decision about that evidence, not a cryptographic attestation.

## Requirements and modules

```sh
pmake new shared --app static --sharing shared --quality 90 --yes
pmake new mobile-team --app mobile --sharing shared --yes
pmake plan ssr-app --app web --rendering ssr --channel fresh --out ssr.json
pmake plan accounts --app web --features auth,jobs,uploads --channel fresh --out accounts.json
pmake plan api-worker --app api --features jobs --out worker.json
```

Advanced flags: `--rendering spa|ssr`, `--connectivity online|local-first`, `--sharing device|shared`, `--workload interactive|read-heavy|write-heavy|batch`, `--concurrency <number>`, `--budget minimal|flexible`, `--experience beginner|experienced`, `--reliability standard|redundant`. They also accept a strict JSON file through `--requirements`. The four original sliders retain their meanings; reliability is a separate requirement and never an uptime promise.

`backend` creates a Fastify npm workspace, typed client, bounded requests, exact CORS origin and environment examples. Root install/check/build includes both workspaces; `npm run dev:backend` starts the backend separately. Android emulator/device addresses differ from localhost; generated docs/BACKEND.md gives the contract. Shared clients are online; offline conflict handling is not implemented.

`auth` adds pinned Better Auth email/password sessions, account UI for browser clients and per-user task ownership. `uploads` requires auth and adds bounded private files, metadata and short-lived owner-only downloads. `jobs` adds PostgreSQL queue persistence, retries, dead letters, fenced leases and a separate echo worker. These modules require PostgreSQL and explicit migrations. Auth/uploads/SSR remain preview integrations until their real dependencies and services can be validated; this release does not claim email delivery, native login, shared object storage or arbitrary job handlers.

In the generated server/workspace:

```sh
npm install
npm run db:up       # explicit project-owned local PostgreSQL; requires Docker
npm run db:migrate  # when feature modules are selected
npm run dev
npm run worker     # jobs: separate terminal
npm run job:enqueue -- "Process this message"
npm run db:status
npm run db:down     # retain the volume
```

For a client workspace, add `--workspace backend` after `npm run`. Local credentials are created only by db:up, stored in .project-maker/database.env with mode 0600, and never included in source artifacts. No .env is overwritten. The Docker namespace includes both source identity and real directory identity, preventing replay copies from silently sharing a service namespace. `doctor --plan` diagnoses prerequisites without installing tools or starting services.

Live feature verification can use `--verify --database-env /path/to/disposable-database.env`. Only DATABASE_URL, BETTER_AUTH_URL, BETTER_AUTH_SECRET and CLIENT_ORIGIN are selected, and only the live feature test phase receives them. Run migrations on the disposable database first. A missing test, skip, failed probe or absent service cannot count as PostgreSQL success. Plain PostgreSQL repository probes still require external runtime evidence; SQLite checks do not establish PostgreSQL behavior.

## Team rules

```json
{
  "schemaVersion": 1,
  "id": "our-team",
  "allowedAdapters": ["builtin", "vite"],
  "allowedChannels": ["verified", "fresh"],
  "minimumQuality": 80,
  "preferredArchitecture": "modular",
  "versions": { "typescript": "5.9.3" }
}
```

Use `--policy team.json` or multiple paths. Policies compose in order: minimum quality raises the floor, the first applicable preferred architecture fills an automatic choice, all adapter/channel constraints apply, and conflicting exact pins fail. User choices cannot weaken minimum quality or allowlist constraints. Unknown fields, commands and hooks are rejected. `compare` offers up to three viable choices with reasons; `recipes list --json` lists implemented capabilities and matching promoted evidence.

`--profile` accepts legacy flat profiles and version 2 intents: `{ "schemaVersion": 2, "profile": {...}, "requirements": {...}, "features": [...] }`. `--save-profile` exports an intent; frozen plans retain the full policies, catalog and literal pack.

## Application services

The CLI, the Ink workbench and library callers share typed services in `src/application/`. They are exported from the package root; none imports Commander, React or Ink.

```ts
import {
  createDraft,
  editDraft,
  previewDraft,
  planFromDraft,
  alternativesFor,
} from "project-maker";

let draft = createDraft({
  catalog,
  profile: { app: "web", quality: 30 },
  policies,
});
draft = editDraft(draft, { requirements: { rendering: "ssr" } }); // a new immutable draft
const preview = previewDraft(draft); // pure
const { plan } = await planFromDraft(draft, { cache, signal });
```

- **Draft.** `IntentDraft` holds only _requested_ values: profile, requirements, explicitly selected features, an adapter (`auto` or an id), channel, offline, the loaded catalog and policies, and an optional validated snapshot or pack. `createDraft` layers defaults, preset, imported intent, then explicit values. `editDraft` replaces requested values and bumps `inputRevision`; the original flags are never read again, so an interactive edit always wins over its import. Policy floors, preferred architectures and pins are derived on demand (`effectiveIntent`) and never written back.
- **Preview.** `previewDraft` is synchronous and has no filesystem, network, process, environment or terminal access. It returns `{ status: "valid" }` with the requested and effective values, the recommendation, per-feature reasons (`explicit` or `implied` with the cause), every policy adjustment (including the quality floor against the requested quality), viable adapters and channels, and an `evidence` field that is always `not-assessed`. Known incompatibilities return `{ status: "invalid", code, message, fields }` with stable field identifiers such as `requirements.rendering`; any other exception is a defect and propagates. Preview never states capacity, cost or uptime.
- **Planning.** `planFromDraft` is the only service that reads metadata, the verified-snapshot cache or the npm runtime, and only when called. It reads a fresh, validated npm/runtime identity for each call (`runtimeIdentity()`); nothing is memoized process-wide. It keeps the verified-scope fallback: a promoted snapshot is used only for its exact promoted scope, otherwise the plan falls back to bundled pins (`scopeFallback: "bundled-pins"`) or, for an explicitly supplied snapshot, keeps it labeled unverified. Policy pins, explicit snapshots and the fresh-candidate status behave as before; `SetupPlan` schemas and digests are unchanged.
- **Cancellation and teardown.** Pass an `AbortSignal`. When one metadata worker fails or the signal aborts, siblings are told to stop, no new request starts, no later cache write is made, and the call settles only after every worker, including one mid-request, has returned. A caller may start a replacement resolution as soon as the previous call settles. Records committed before the failure may remain.
- **Alternatives and recipes.** `alternativesFor` returns at most three choices in a fixed order (`current`, `architecture:thin`, `architecture:modular`), deduplicated by the recipe and adapter generation would use. Each carries a selection `patch` naming only the requested fields it changes; apply it with `editDraft`. Known incompatibilities appear in `excluded` with an explanation. `recipeCatalog` is the existing `recipes list --json` result; `describeRecipe(id, catalog)` adds a read-only presentation of one recipe's adapters and which features the shared analysis accepts, rejecting unknown ids with the available ones. These are views over the code registries, not a second registry.
- **Evidence.** `describeEvidence` labels what a snapshot proves: `not-assessed`, `bundled-pins` (reviewed pins, not runtime proof), `unverified-candidate`, or `promoted` for its exact recipe, runtime and policy scope only.

## Interactive workbench

`project-maker new` opens the workbench on a terminal. `--ui auto` (default) keeps the existing behavior: interactive on a suitable terminal, headless with `--yes`, `--dry-run` or `--json`. `--ui ink` requires a raw-mode terminal and fails `UI_MODE_CONFLICT` (exit 2, before anything is read) if combined with `--yes`, `--dry-run` or `--json`. `--ui plain` never prompts and requires `--yes` or `--dry-run`. A missing terminal, `TERM=dumb` or an unknown mode is a structured error; the tool never generates from defaults because a terminal was absent. `--screen-reader` (or `INK_SCREEN_READER=true`) renders a short linear text view with no borders, bars or animation. `NO_COLOR` (any non-empty value), `TERM=dumb` or a stream without color remove all color; focus, validation and status are always also text. `--ui` and `--screen-reader` apply to `new`; maintenance commands keep their text output until their interactive views exist.

Keys: Tab/Shift+Tab or ↑/↓ move between controls; ←/→ adjust the focused slider or choice, Home/End jump to its limits; Enter commits an edit or activates the focused action once; Esc closes an edit (restoring the last committed value), then goes back, then cancels; `p` opens review; `q` and Ctrl+C cancel. While the project name is focused every printable key, including `q` and `p`, is text; edits there are committed on Enter, Tab or ↑/↓, a name that fails validation stays in the editor with its message and is never committed, and editing is append-only (no cursor movement). A previewed recommendation always reflects the last committed value, and when a change makes the draft invalid the last valid result stays visible, labeled stale, with the controlling fields named.

Two more screens open with `]` and `[`. **Advanced** edits the product and workload requirements (rendering, connectivity, data sharing, workload, concurrent activity, budget, team experience, reliability) and the backend, auth, jobs and uploads features. Concurrency is separate from monthly customers and reliability from tooling quality; `r` resets the focused choice (Ctrl+R a number) and _Reset requirements_ resets only that group. A feature row says whether it is selected by you, included because something else needs it (with the reason), locked, or unsupported here (with the shared analysis' reason and a corrective edit). Selecting an included dependency pins it; removing one that another selection still needs is refused with the reason. An explicit auth or backend stays when the condition that implied it is removed, and changing the application or architecture keeps a now-conflicting choice and explains the fix instead of dropping it. **Setup** edits the adapter (Auto or a supported one), channel, offline, install, verify, output, cache and npm cache folders and an optional verification env file. Verify implies install without clearing an explicit install. The side pane separates downloading and running an official creator from installing application dependencies, and shows the quality floor and winning policy constraints beside your unchanged request.

Typing a path never reads it. _Load_ reads one bounded regular file (links, directories and oversized files are refused) for a catalog (2 MiB), policy (256 KiB), requirements overlay (64 KiB), template pack or version snapshot (8 MiB) and applies it only if the existing parsers accept it; otherwise the previous input is untouched and the reason is shown without file contents. Loaded inputs show their path, digest and id; _Clear_ removes one (the catalog returns to the default). Policies form an ordered list: ←/→ change order, `x` removes, and order decides which floor, preference or pin applies. A verification env file is checked once for the reference only: its values are never rendered or stored, and a multiline, control-bearing or over-8 KiB value is rejected. Typed digits on a slider open an exact-value editor within the slider's physical bounds (GB, customers, months, quality 0–100); the value is committed exactly. What you edit, including loaded inputs and setup settings, is what is planned and generated; the original flags are not read again.

**Compare** lists up to three viable choices for the project as it stands, using the same analysis, policies, adapter and channel as planning and headless `compare`: the current recommendation first, then distinct thin and modular architectures (microservices stay an explicit choice, never inferred from scale). Each explains its boundaries, deployment units, operating responsibilities and cost drivers in prose, with no price, capacity or confidence figure. Enter chooses an option by applying only its architecture patch; the loaded inputs, features, policies and settings are unchanged, any resolved review is invalidated, and the comparison is recomputed. Choices that policy forbids or the analysis rejects are listed as excluded with the reason and fix and cannot be selected. A choice that conflicts with a loaded template pack stays selectable and says so; the pack is never removed. **Recipes** shows a recipe's app, architecture, adapters with creator range, supported features and the stages that stay unavailable for that application type (browser, native), and keeps three facts separate: prospective fit, version metadata (a bundled snapshot stays "bundled, unverified"), and execution evidence. Evidence is read only when you press Enter on _Read local evidence_ (one bounded read of the cache's promotion record). It is labeled applicable only if its recipe, adapter, storage, tier, full input scope (profile, requirements, features, policies, layers, pack), check suite and the current runtime all match; otherwise the reasons are listed and its stages are marked as another scope's, informational only. A missing record, a damaged record and valid evidence for another scope are three different statuses, and none is an observed failure of your project. The review screen also lists the stages that will not be verified (browser, native, PostgreSQL, SSR/auth HTTP) before anything is generated. Nothing here promotes a snapshot; promotion stays the explicit `catalog promote` command.

`recipes show <id> [--json] [--catalog <path>] [--cache <directory>]` prints the same recipe detail as a new versioned `recipe-detail` document (the existing `recipes list` and `compare` results are unchanged). The id is only looked up in the code registry, so an unknown or path-like id fails with `UNKNOWN_RECIPE` and the available ids.

**Review & create** is the last step and needs an explicit resolution. Opening review (`p`, or _Review & create_) resolves the current draft: only the selected package metadata and cache are read, plus read-only Node/npm probes. No creator runs, nothing is installed and no files are created. Resolution is one request bound to the draft revision; Esc (or Ctrl+C) cancels it and keeps your choices, a late or superseded result is dropped, and a replacement waits until the cancelled one has fully stopped. Enter is consumed while resolving. On success the screen shows an immutable plan and an _execution review_: plan id, target, the exact creator and template (or the built-in renderer), whether versions are bundled, cached or a fresh unverified candidate and how old, the runtime, whether the file inventory is known now (built-in) or prospective (upstream creators), what installs and verifies, the stages that will not be verified, and the verification file only as a path and digest. Focus starts on _Back_, never _Create_; Create applies exactly the plan shown, without re-resolving. Any edit to the profile, requirements, features, policies, adapter, channel, setup settings or loaded inputs discards the review. _Refresh versions_ (fresh channel, online) bypasses the metadata TTL for one resolution and never promotes anything. _Save plan to_ writes the plan in the existing format to a new file and never overwrites one. A failed resolution keeps your choices, shows its stable code with a remedy and offers _Resolve again_.

The review is bound by its own digest to the plan id, the canonical output folder and name, the cache paths, the effective install/verify/offline choices, the checked npm and Node identity (CLI path, version and a SHA-256 of its entrypoint) and, for verification, the env file's path, size, file identity and digest. Immediately before any effect, the executor re-checks all of it. A changed npm or Node returns `RUNTIME_CHANGED`; a changed setting, plan, verification file or a destination that now exists returns `REVIEW_CHANGED` or `TARGET_EXISTS`; a tampered review returns `REVIEW_INVALID`. Each stops before a destination, journal or process exists and requires a new review. A verification file is read only when verify is on, and a multiline, control-bearing or oversized selected value is rejected as `INVALID_VERIFICATION_VALUE` without echoing it. Headless `--yes` runs plan and apply as before; the library accepts the same review through `executeGenerate(plan, settings, { review })`.

**Creating** happens inside the same interface. Enter on _Create project_ starts exactly the reviewed plan; the screen becomes _Running_ and lists the phases that plan forecasts (publish source, install, and, when verification is on, the checks), each pending until the engine reports it. Nothing is estimated: a phase shows running, passed, failed, cancelled, timed out or not run with its measured time, and a phase that was not forecast is added when it is observed. Output is shown per phase or for all phases from a 256 KiB in-memory window (older lines are counted, not kept), sanitized of control sequences and redacted of supplied secrets, and redrawn at most about ten times a second; PgUp/PgDn scroll, `f` follows the end, and neither touches the run. Ctrl+C cancels through the coordinator (a second press terminates immediately); `q` and Esc cannot leave a running operation, and SIGTERM takes the same path. The result shows source, install and verification as independent statuses (so a failed install still says the source is ready, and verification stages that cannot run are listed as not verified, never as passed), the project and artifact ids, the run id, anything kept for inspection and the next commands, shell-quoted. _Export summary to_ writes a bounded, sanitized text summary to a new file you type (it never overwrites). Enter, Esc or q then leaves; the same summary is printed to the terminal and the exit code is 0, 130 for a cancellation or the failure's own code.

**Inspect** (`[`/`]`, after Recipes) shows three read-only views, and each runs only when you press Enter on it. _Diagnose tools_ runs the existing doctor once, with its fixed commands and short time and output limits; it uses the resolved review's plan when one is current (so creator, Docker or mobile tools are included) and otherwise only the base checks, lists required and optional tools separately with their detected versions and fixes, and states that native execution is not performed. A missing optional tool never marks generation impossible. Esc stops a running diagnostic and its probes. _Read cache inventory_ lists the captured source artifacts in the Setup cache folder, with recipe, lock captured or source only, size and age, reports unreadable or unsafe records without touching them, and says dependency-cache completeness is not assessed (an artifact is not a promise of an offline `npm install`). Enter on an artifact reads its record: package name, adapter, plan id, lock digest, files with modes and whether each blob is present, and the verification evidence for that artifact only (this artifact, another artifact, none or unreadable; version metadata is labelled as such). Enter on a file shows a bounded preview of the verified bytes with control sequences removed, or says it is binary or too large. A missing or cleared artifact says so; nothing is recreated. _Review export_ and _Review replay_ take a typed destination (replay: a folder and an optional new folder name), check it and write nothing; Create then runs the existing journaled export or replay, which refuse any existing path and copy bytes and executable modes exactly. Replay keeps the captured package name whatever the folder is called. Nothing here prunes, repairs, installs or contacts a network.

The layout follows both dimensions: side by side at 100×32 and larger, side by side with compact text from 78 columns, stacked from 60 columns. The documented targets are 120×40, 80×24 and 60×24; the minimum is 60×18. Below that only size guidance is shown, nothing can change invisibly and Esc or q exits. Long lists scroll with the focused control kept visible, text is clipped by terminal cell width (wide characters count two, combining marks none), and resizing never changes your choices. Component labels and the linear mode are a good-faith attempt at assistive-technology support; they are not a certified accessibility claim.

The interface is also exercised on a real pseudo-terminal by `npm run verify:terminal` (see `scripts/terminal-tests/README.md` and `docs/terminal-validation-results.json`); stream-based component tests alone do not prove raw-mode keys, resizing or signal cleanup.

## Operation history

Every `new`/`apply`/`probe` (and `artifact replay`/`export`) is an operation with a random `runId`. `executeGenerate(plan, settings, { signal, onEvent })` and `startGenerate(...)` (which also returns `cancel()`) are the shared coordinator behind the CLI and library; `readRun(cache, runId)` validates a record. State lives under `<cache>/runs/<runId>/`, created privately and exclusively (mode 0700/0600, never following a symlink or overwriting a record):

- `intent.json`: immutable, written before any creator, publication or install effect. It holds identities, the target, flags and a path and SHA-256 for an explicit verification environment file, never its values.
- `events.ndjson`: strict, schema-versioned semantic boundaries with strictly increasing sequence numbers (`operation.started`, `phase.started`/`phase.finished`, `resource.allocated`, `source.published`, `lock.captured`, `operation.cancelling`, `operation.finished`, `operation.warning`, `artifact.replayed`/`exported`). Each required boundary is flushed before the next mutation. If one cannot be recorded, the next mutation is blocked (`JOURNAL_FAILED`) and active owned work is cancelled; the original outcome is preserved. A start without a finish is never read as success, and an unterminated trailing line leaves earlier lines valid.
- `operation.log`: sanitized child output, separate from events.
- `result.json`, then the closing `operation.finished` event: a strict terminal result with separate `source`, `install` and `verification` status, the canonical project path, the source and installed artifact ids, retained staging paths and the evidence reference. A result without `operation.finished` is reported as an audit gap.
- `evidence.json`: this attempt's `SetupEvidence`. The result and CLI output name the real `evidencePath`; the old artifact-derived `.evidence.json` sidecar is no longer written, so verifying the same artifact again never collides. Old files remain readable history.

Phase output is decoded incrementally and published only as complete sanitized lines: terminal control sequences (including ones split across chunks), C0/C1 characters and known credentials are removed, and exact supplied verification values are redacted. Limits: 16 KiB per logical line (a longer line is replaced whole by a notice), 256 KiB UI ring (`LineRing`), 8 MiB persisted log, 10,000 semantic records (the last 100 reserved for cancellation, resource and final records), 256 KiB per record, 8 MiB for intent/result JSON. Exceeding the log or backlog bounds truncates with a recorded warning and never fails the operation. Redaction is bounded best-effort protection for what Project Maker records; it does not confine third-party code, which still runs with your permissions.

An explicit `--database-env` file must select only single-line values of at most 8 KiB without control characters; otherwise `INVALID_VERIFICATION_VALUE` is returned before any record or effect, without echoing the value. Values are used only by the live feature phase and are never written to intent, events, logs, results, evidence or error JSON.

Cancellation has one path. `cancel()`, an `AbortSignal`, and (for the CLI) SIGINT/SIGTERM all request an orderly stop of the child process group and cleanup of owned files; a repeated request terminates immediately. The call settles only after the child has closed, or reports its shutdown as `uncertain` if closure was not observed. Listeners are registered before any work and always removed. Source that was already published, foreign files and replaced lock files are preserved. SIGKILL and power loss have no cleanup guarantee. Process-group shutdown is exercised on POSIX only; Windows `taskkill` behavior is implemented but not verified.

After source is published, install and checks hold the project's exclusive lease `<project>/.project-maker/operation.lock` (a strict record with run id, random token, PID and a private host-instance identity). A lock that exists, however old or malformed, is refused and left untouched, and a lock that was replaced is preserved rather than removed. Nothing signals a recorded PID or removes a lock by age. `runs release-lock` (below) is the only way a lock is removed outside its owner.

### Run history and conservative retry

`project-maker runs list|show` are read-only. They read bounded, strict records under `<cache>/runs/` (a missing cache or run is reported, never created), validate run ids as UUIDs (never paths), and report each run's state (`complete`, `incomplete` when the closing record is missing, `corrupt` or `unsupported` for a newer schema), the last validated boundary, an unfinished trailing line, and the recorded `source`, `install` and `verification` status. `show` also compares the project on disk without executing anything: the completion manifest and its recorded digest, every captured source entry (real ancestors, exact name case, regular unlinked file, captured executable bit and bytes; `node_modules`, build output and unrelated files are neither read nor reported), the managed `project-maker.state.json` and `package-lock.json`, and the operation lock (owner metadata is shown as a diagnostic only). It then says whether a retry is allowed and, if not, each stable reason code (`SOURCE_NOT_PUBLISHED`, `CACHE_PROVENANCE_MISSING`, `GENERATOR_MISMATCH`, `MANIFEST_MISMATCH`, `SOURCE_CHANGED`/`MISSING`/`MODE`/`LINKED`/`CASE`, `UNCAPTURED_LOCK_PRESENT`, `LOCK_CHANGED`, `STATE_MISMATCH`/`STATE_UNSAFE`, `OPERATION_LOCKED`, `RUN_CORRUPT`, `RUN_UNSUPPORTED`) with its remedy.

`runs retry <runId> --install` and/or `--verify` (verify implies install) re-runs only dependency installation and checks for a source that is proven complete and unchanged. It never re-runs the creator, republishes source, runs migrations or deletes anything. A run that crashed after its manifest was written is incomplete history but its source can be retried; one that crashed before is never resumed. With a captured lock (from a previous install, or part of a replayed artifact) it runs `npm ci` and does not refresh the lock; without one it runs `npm install` only if no `package-lock.json` exists at all, and says it resolves transitive dependencies anew. A lock file this tool did not capture blocks the retry and is never deleted or adopted. The retry takes the project's exclusive lease, repeats the whole comparison under it, and stops with `REVIEW_CHANGED` (before any journal, process or change) if anything the review froze differs, or `RUNTIME_CHANGED` if npm differs. It records its own run (`retry` intent with the original run id, its own events, log, result and `evidence.json`), so repeated verification of identical bytes never collides and the original run is never modified. `--project <path>` must name the project the run created.

`runs release-lock <runId> --project <path> --yes` removes one lock only with same-host proof that its owner is gone: this machine's private host-instance record must match the lock's, the recorded PID must report `ESRCH` to a zero-signal probe (alive, reused, permission-denied, another host, a missing host record, a malformed lock or a symlinked or linked lock all block), and the file must still be exactly the one inspected (device, inode, link count, size, digest and token are compared against the opened handle immediately before removal; a replacement is preserved). No process is ever signalled. These are ordinary precondition guards, not a crash-atomic or hostile-race transaction. If proof is unavailable, replay the artifact into a new destination instead. In the workbench, the Inspect screen's _Read operation history_ lists runs and shows the same comparison and blockers, with the terminal commands to run; the interface itself never retries or releases anything. The Inspect screen also reviews and applies a managed source upgrade for the artifact it has open (see [UPGRADES.md](UPGRADES.md)).

## Cache and byte replay

```sh
pmake cache list --json
pmake artifact export ARTIFACT_ID ./portable-source
pmake artifact replay ./portable-source/artifact.json copy-name --output ./copies
pmake cache prune --older-than 30
```

`--cache` selects Project Maker metadata/source storage; `--npm-cache` selects a separate npm cache. Default source cache lives in the OS temporary directory and may be cleared by the OS; export durable artifacts you intend to keep. Replay writes identical captured bytes and executable modes without a registry, creator or install. A replay name changes only the destination; captured package metadata retains its original name. Installed artifacts include the captured lock. Dependency installation still requires a complete dependency cache or registry connection; source-ready never promises offline npm ci.

Cache pruning preserves every referenced artifact and unknown files. It removes only recorded, unchanged, old, unreferenced blobs. Corrupt records stop pruning. Interrupted or ambiguous creator staging is retained for inspection. Logs are bounded and redact common credential patterns; third-party code still runs with the caller's filesystem authority and can read its environment's user-level files.

Each project includes docs/DEPLOYMENT.md and docs/MAINTAINER.md with its actual commands, exact version context, storage boundaries and dated official handoffs. Generation never deploys, signs into a provider or creates cloud resources.
