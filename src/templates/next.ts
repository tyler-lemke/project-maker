import ts from "typescript";
import { planRecommendation } from "../setup/planner.js";
import { ProjectError } from "../domain/errors.js";
import type { SetupPlan } from "../setup/contracts.js";
import { jsonFile, type FileMap } from "./types.js";
export function nextLayer(
  own: FileMap,
  upstreamPackage: string,
  upstreamConfig: string,
  plan: SetupPlan,
): FileMap {
  const next = plan.snapshot.extras?.next;
  const eslint = plan.snapshot.extras?.["eslint-config-next"];
  if (!next || !eslint || next !== eslint)
    throw new ProjectError(
      "NEXT_GROUP_UNAVAILABLE",
      "Next.js setup needs a compatible frozen Next/eslint group. Resolve --channel fresh first.",
    );
  const parsed = ts.parseConfigFileTextToJson("tsconfig.json", upstreamConfig);
  if (parsed.error || !parsed.config || typeof parsed.config !== "object")
    throw new ProjectError(
      "UPSTREAM_CONTRACT",
      "Next.js must provide a supported TypeScript configuration.",
      1,
    );
  const config = parsed.config as {
    compilerOptions?: Record<string, unknown>;
    include?: string[];
    exclude?: string[];
  };
  const upstream = JSON.parse(upstreamPackage) as Record<string, unknown>;
  const ours = JSON.parse(own["package.json"]!) as {
    scripts: Record<string, string>;
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };
  const files = { ...own };
  for (const path of [
    "index.html",
    "src/main.tsx",
    "src/styles.css",
    "vite.config.ts",
    "tsconfig.server.json",
    "scripts/run.mjs",
  ])
    delete files[path];
  files["tsconfig.json"] = jsonFile({
    ...config,
    compilerOptions: {
      ...config.compilerOptions,
      strict: true,
      noUncheckedIndexedAccess: true,
    },
    include: [
      ...new Set([
        ...(config.include ?? []),
        "shared/**/*.ts",
        "server/**/*.ts",
        "tests/**/*.ts",
        "vitest.config.ts",
      ]),
    ],
    exclude: [
      ...new Set([...(config.exclude ?? []), "backend", "node_modules"]),
    ],
  });
  files["src/workspace.tsx"] = '"use client";\n' + files["src/App.tsx"]!;
  delete files["src/App.tsx"];
  files["src/app/globals.css"] = own["src/styles.css"]!;
  files["src/app/layout.tsx"] =
    `import type { ReactNode } from "react";\nimport "./globals.css";\nexport const metadata = { title: ${JSON.stringify(plan.profile.name)},description: "A clear space for your next move." };\nexport default function Layout({children}: {children: ReactNode}) {return <html lang="en"><body>{children}</body></html>;}\n`;
  files["src/app/page.tsx"] =
    `import { App } from "../workspace";\nimport { getApp } from "../../server/next-app";\nimport { headers } from "next/headers";\nexport const dynamic = "force-dynamic";\nexport const runtime = "nodejs";\nexport default async function Page() {const app = await getApp();const response = await app.inject({method:"GET",url:"/api/tasks",headers:{cookie:(await headers()).get("cookie") ?? ""}});const tasks: unknown = response.statusCode === 200 ? response.json() : [];return <><div className="sr-only" aria-live="polite">{Array.isArray(tasks) ? tasks.length : 0} saved tasks in your workspace.</div><App /></>;}\n`;
  files["server/next-app.ts"] =
    `import { createApp } from "./app.js";\nlet instance: ReturnType<typeof createApp> | undefined;\nexport function getApp(): ReturnType<typeof createApp> {if (!instance) instance = createApp().catch(error => {instance=undefined;throw error;});return instance;}\n`;
  files["src/app/api/[...segments]/route.ts"] =
    `import { getApp } from "../../../../server/next-app";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function handle(request: Request): Promise<Response> {
  const url = new URL(request.url); const app = await getApp();
  let payload: string | undefined;
  if (!["GET","HEAD"].includes(request.method)) {
    const chunks: Uint8Array[] = [];let bytes=0;const reader=request.body?.getReader();
    try {if(reader)while(true){const {done,value}=await reader.read();if(done)break;bytes+=value.length;if(bytes>2*1024*1024)return Response.json({error:"Body too large"},{status:413});chunks.push(value);}}
    finally {await reader?.cancel();}
    payload=Buffer.concat(chunks).toString("utf8");
  }
  const headers: Record<string,string> = {};for(const name of ["cookie","content-type","origin","authorization"]) {const value=request.headers.get(name);if(value)headers[name]=value;}
  const result=await app.inject({method:request.method as "GET"|"POST"|"PATCH"|"DELETE"|"OPTIONS",url:url.pathname+url.search,headers,...(payload === undefined ? {} : {payload})});
  const responseHeaders=new Headers();for(const [name,value] of Object.entries(result.headers))if(value!==undefined){for(const item of Array.isArray(value)?value:[String(value)])responseHeaders.append(name,item);}
  return new Response(result.statusCode===204?null:new Uint8Array(result.rawPayload),{status:result.statusCode,headers:responseHeaders});
}
export {handle as GET,handle as POST,handle as PATCH,handle as DELETE,handle as OPTIONS};
`;
  ours.dependencies.next = next;
  if (planRecommendation(plan).qualityTier !== "prototype") {
    ours.devDependencies["eslint-config-next"] = eslint;
    files["eslint.config.js"] =
      `import base from "./eslint.project-maker.config.js";\nimport next from "eslint-config-next/core-web-vitals";\nexport default [...next,...base];\n`;
    files["eslint.project-maker.config.js"] = own["eslint.config.js"]!;
  }
  const scripts = {
    ...ours.scripts,
    dev: "next dev --hostname 127.0.0.1",
    build: "next build",
    start: "next start --hostname 127.0.0.1",
    typecheck: "tsc --noEmit",
  };
  for (const name of ["dev:web", "dev:server"])
    delete scripts[name as keyof typeof scripts];
  delete ours.devDependencies.vite;
  delete ours.devDependencies["@vitejs/plugin-react"];
  files["package.json"] = jsonFile({ ...upstream, ...ours, scripts });
  files[".gitignore"] = files[".gitignore"]! + ".next/\nnext-env.d.ts\n";
  files["README.md"] =
    `# ${plan.profile.name}\n\nNext.js App Router starter with server rendering, a client task workspace and colocated task API handlers. Requires Node.js 24+ and npm.\n\nRun npm install, npm run dev, then open http://127.0.0.1:3000. npm run check verifies types, behavior and the selected tooling tier. npm run build produces the Next.js production server; npm start runs it. Keep next.config.ts and the Next.js TypeScript plugin. No static export is promised for this server recipe.\n\nThe backend factory uses Node persistence and HTTP validation. PostgreSQL configuration and optional feature migrations are documented in docs/ARCHITECTURE.md and docs/FEATURES.md when present. Deployment requires a Node host, HTTPS and durable storage/database configuration. Source-ready status does not imply browser or database verification.\n`;
  return files;
}
