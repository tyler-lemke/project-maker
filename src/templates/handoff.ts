import type { SetupPlan } from "../setup/contracts.js";
import { clientHandoff } from "./guides.js";
import { planRecommendation } from "../setup/planner.js";
import type { FileMap } from "./types.js";

export function handoffFiles(plan: SetupPlan, files: FileMap): FileMap {
  const rec = planRecommendation(plan);
  const server =
    ["web", "api"].includes(plan.profile.app) ||
    plan.features?.includes("backend");
  const pkg = JSON.parse(files["package.json"]!) as {
    scripts: Record<string, string>;
  };
  const commands = Object.keys(pkg.scripts)
    .sort()
    .map((name) => `- npm run ${name}`)
    .join("\n");
  const next = plan.snapshot.extras?.next;
  const clients = clientHandoff(plan);
  const guidance = clients
    ? clients.guidance
    : plan.adapter === "next"
      ? "Run the Next.js Node production server after npm run build. The SSR/API recipe cannot use static-only hosting. Set the host binding to the container interface when deploying; keep it on loopback for development."
      : plan.profile.app === "static"
        ? "Deploy dist/web to a static host. VITE_API_BASE_URL is public and fixed at build time when a backend is selected. Deploy backend separately and allow the exact browser origin."
        : plan.profile.app === "mobile"
          ? "Use a matching Expo development build/device for native verification, then EAS Build for distribution. Web export is a separate deliverable. EXPO_PUBLIC_API_BASE_URL is public; devices must reach the backend origin."
          : plan.profile.app === "cli"
            ? "Build with npm run build and run dist/src/main.js. Choose a scoped package name and remove private:true only when publishing is explicitly intended."
            : "Build the generated Node server/container, bind HOST=0.0.0.0 inside the container, and terminate HTTPS at the host. Microservices need separate process and database ownership; the gateway uses configured upstream origins.";
  const references =
    clients?.references ??
    "[Node hosting](https://nodejs.org/en/learn/getting-started/how-to-install-nodejs), [Next self-hosting](https://nextjs.org/docs/app/guides/self-hosting), [Expo EAS](https://docs.expo.dev/build/introduction/), [Cloudflare static deployment](https://developers.cloudflare.com/pages/), [AWS ECS](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/Welcome.html), [PostgreSQL backup](https://www.postgresql.org/docs/current/backup.html)";
  const deployment = `# Deployment handoff\n\nGenerated guidance reviewed 2026-10-04. Hosting selection: ${rec.hosting}. No infrastructure or accounts were created.\n\n${guidance}\n\n${server ? `Persistence: ${rec.storage}. ${rec.storage === "postgres" ? "Use a private PostgreSQL endpoint and inject DATABASE_URL at runtime. Run one migration job before concurrent releases. Back up and test restore procedures." : "SQLite requires one application instance and a durable volume containing data/. Back up WAL consistently."} Secret variables belong in the server environment, never public client variables. The local Docker helper only operates its own namespace and retains database volumes on down.\n` : ""}\n${plan.features?.includes("auth") ? "Auth requires a random BETTER_AUTH_SECRET, an exact HTTPS BETTER_AUTH_URL, and the exact CLIENT_ORIGIN. Supply recovery/verification email delivery separately.\n" : ""}${plan.features?.includes("jobs") ? "Run the worker independently. Reserve a database connection budget per worker and use an idempotency contract for every new handler.\n" : ""}${plan.features?.includes("uploads") ? "Mount durable private UPLOAD_ROOT storage and include it in backups. A local disk is not shared across horizontally scaled instances; implement an object-store adapter before that deployment.\n" : ""}\nRun npm ci from the captured lock, npm run check, and npm run build. Perform browser/device and real database smoke checks in the deployment environment before release. Slider inputs are assumptions; measure load and recovery before increasing replicas.\n\nProvider references: ${references}. Provider prerequisites and pricing can change; these links are handoffs, not provisioning instructions.\n`;
  const context = `# Maintainer context\n\nGenerator ${plan.generatorVersion}; adapter ${plan.adapter}; recipe ${plan.recipe}; snapshot ${plan.snapshot.id}. Metadata checked ${plan.snapshot.checkedAt}; status ${plan.snapshot.verification}. Source capture and lock capture are separate from execution evidence.\n\n## Commands present in this project\n\n${commands}\n\n## Boundaries\n\nKeep shared/ domain code independent of framework/database code. Server repositories own persistence; clients receive only public configuration. Preserve upstream configuration and literal pack overrides. Never check .env, .project-maker runtime state, credentials or user data into a source artifact. Do not edit project-maker.json; use the managed upgrade review workflow and retain backups.\n\n## Version context\n\nNode ${plan.runtime.node}; npm ${plan.runtime.npm}; TypeScript ${plan.snapshot.catalog.versions.typescript}; ${clients ? clients.version : next ? `Next.js ${next}; [App Router docs](https://nextjs.org/docs/app).` : plan.profile.app === "mobile" ? `Expo ${plan.snapshot.catalog.versions.expo}; [SDK documentation](https://docs.expo.dev/versions/v${plan.snapshot.catalog.versions.expo.split(".")[0]}.0.0/).` : `[Vite guide](https://vite.dev/guide/); Vite ${plan.snapshot.catalog.versions.vite}.`}\n\nSelected feature contracts and migrations are in docs/FEATURES.md when present. Live PostgreSQL/browser/native results must be recorded independently; a source or build check cannot replace them. See docs/DEPLOYMENT.md for runtime, storage and hosting requirements.\n`;
  return { "docs/DEPLOYMENT.md": deployment, "docs/MAINTAINER.md": context };
}
