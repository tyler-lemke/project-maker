# Launchpad

A working web starter generated with Project Maker.

## Run locally

Requires Node.js 24+ and npm. No cloud account or API key is needed.

```sh
npm install
npm run dev
```

Open the Vite URL printed by the development server (usually http://127.0.0.1:5173).

## Verify and build

```sh
npm run check
npm run build
npm start
```

The production server serves the browser build and API on the same origin. API-only starters expose JSON routes. Local binding defaults to 127.0.0.1; containers explicitly set HOST=0.0.0.0. The sample has no authentication: add account boundaries and authorization before exposing private data.

## Decisions

- Stack: React + Vite + Fastify + TypeScript
- Topology: thin
- Deployment storage: sqlite
- Local storage: sqlite
- Hosting guidance: local
- Tooling tier: production

See [the architecture record](docs/ARCHITECTURE.md) for reasons, source links and evolution guidance.

## SQLite

Local data persists under data/. Use one application instance with a durable volume. Node 24 SQLite is experimental; migrate behind the repository interface when native stable driver requirements or distributed writes demand it. Back up the database including WAL consistently.




## Deployment

Commit your generated lockfile and build the Dockerfile. Choose a container host; inject DATABASE_URL for managed PostgreSQL, set NODE_ENV=production and HOST=0.0.0.0, and terminate HTTPS at the host. SQLite requires a durable volume and one instance.

## Sample scope

The server lists the latest 100 tasks. Add cursor pagination, authorization, observability and workload-specific indexes as the product grows. Slider values are design intent, not measured capacity. No deployment or billing operation was performed by generation.

project-maker.json records the normalized inputs, generator/catalog identity and hashes of generated files before dependency installation. Preserve the referenced catalog/pack when reproducing a project. Its absence or malformed contents indicates incomplete generation. The generator refuses existing destinations, including incomplete ones.
