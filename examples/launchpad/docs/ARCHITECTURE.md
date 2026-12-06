# Launchpad

Recipe: **web-thin**. Catalog: **pragmatic-typescript**, revision 2026-10-03.

## hosting

local: Your explicit hosting preference takes precedence over catalog defaults.

Documentation: https://docs.aws.amazon.com/AmazonECS/latest/developerguide/Welcome.html

## topology

thin: One deployment keeps operational overhead small while the product takes shape.

Documentation: https://fastify.dev/docs/latest/Guides/Getting-Started/

## storage

sqlite: SQLite gives a small single-instance app real persistence with minimal operations.

Documentation: https://nodejs.org/docs/latest-v24.x/api/sqlite.html

## Tooling

production: TypeScript strict, Vitest, npm, ESLint, Prettier, Strict lint rules, Environment validation.

## Evolution

- Customer count and data volume are planning inputs, not throughput guarantees. Benchmark the real workload before scaling.
- The sample API is unauthenticated and binds locally by default. Add authorization before exposing private or multi-user data.

Scale inputs express intent. The demo has no claimed capacity benchmark. Preserve domain boundaries, measure representative workloads, and replace the repository before changing persistence.
