# Project Maker

Build a maintainable, opinionated project-starter CLI. User intent includes terminal sliders for data volume, monthly active customers, lifetime and tooling quality; explainable choices across mobile, full-stack web, APIs, static sites and CLIs; interchangeable recommendations; working generated projects.

Read `docs/PLAN.md` and the relevant module before changing behavior. Product decisions belong in the versioned catalog, mechanics belong in the engine, and file rendering belongs in template modules. Keep those boundaries intact.

Use TypeScript with ESM, strict checks, ESLint and Prettier, Vitest and npm. Every supported recommendation must resolve to a generator. Never claim capacity from a heuristic. Architecture is a starting topology, not a scalability guarantee.

Generation must refuse existing paths, validate every output path, create the destination exclusively, write the completion manifest last and never execute commands supplied by catalogs. In-progress files can be visible. Cleanup only owned files and empty owned directories; never recursively delete the destination. Installation is opt-in. No telemetry, credentials or cloud provisioning.

Run `npm run check` after behavior changes. Use `npm run verify:starters` for generated-project checks. Record actual verification and limitations in `docs/VALIDATION.md`; do not mark unavailable checks as passed.

Review rounds are authorized by the invoked planning-workflow skill. Review agents must be read-only unless assigned a specific implementation scope. Task dependencies are tracked in `.beads/` via `br`.
