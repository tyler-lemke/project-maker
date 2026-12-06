import type { FileMap } from "./types.js";
import { jsonFile } from "./types.js";
export function localServiceFiles(projectId: string): FileMap {
  const project = `pm-${projectId.slice(0, 16)}`;
  return {
    "project-maker.services.json": jsonFile({
      schemaVersion: 1,
      kind: "local-services",
      project,
      service: "database",
      volume: "database",
    }),
    "compose.project-maker.yml": `services:\n  database:\n    image: postgres:17-alpine\n    environment:\n      POSTGRES_USER: app\n      POSTGRES_DB: app\n      POSTGRES_PASSWORD: \${PM_DATABASE_PASSWORD:?Run npm run db:up}\n    ports:\n      - "127.0.0.1::5432"\n    volumes:\n      - database:/var/lib/postgresql/data\n    healthcheck:\n      test: ["CMD-SHELL", "pg_isready -U app -d app"]\n      interval: 2s\n      timeout: 3s\n      retries: 30\nvolumes:\n  database:\n`,
    "scripts/db.mjs": `import {spawnSync} from "node:child_process";
import {createHash,randomBytes} from "node:crypto";
import {lstat,mkdir,readFile,realpath,writeFile} from "node:fs/promises";
const baseline=${JSON.stringify(project)};
const project=baseline+"-"+createHash("sha256").update(await realpath(".")).digest("hex").slice(0,8);
const marker=JSON.parse(await readFile("project-maker.services.json","utf8"));
if(marker.schemaVersion!==1||marker.kind!=="local-services"||marker.project!==baseline||marker.service!=="database") throw new Error("Local service ownership marker changed; inspect it before operating Docker.");
const action=process.argv[2];if(!["up","status","down"].includes(action)) throw new Error("Use up, status or down. Down retains the database volume.");
const path=".project-maker/services.json";
let state;
try {const stat=await lstat(path);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>4096)throw new Error("Unsafe local service state");state=JSON.parse(await readFile(path,"utf8"));}
catch(error){if(error.code!=="ENOENT")throw error;}
if(!state&&action!=="up")throw new Error("No project-owned service exists yet. Run npm run db:up first.");
if(!state){await mkdir(".project-maker",{mode:0o700}).catch(error=>{if(error.code!=="EEXIST")throw error;});const stat=await lstat(".project-maker");if(!stat.isDirectory()||stat.isSymbolicLink())throw new Error("Unsafe service directory");state={schemaVersion:1,project,password:randomBytes(32).toString("hex"),secret:randomBytes(32).toString("hex")};await writeFile(path,JSON.stringify(state),{flag:"wx",mode:0o600});}
if(state.schemaVersion!==1||state.project!==project||typeof state.password!=="string"||!/^[a-f0-9]{64}$/.test(state.password)||typeof state.secret!=="string"||!/^[a-f0-9]{64}$/.test(state.secret))throw new Error("Invalid local service state");
function docker(args){const result=spawnSync("docker",["compose","-p",project,"-f","compose.project-maker.yml",...args],{env:{...process.env,PM_DATABASE_PASSWORD:state.password},encoding:"utf8",timeout:90000,maxBuffer:1024*1024,shell:false});if(result.error||result.status!==0)throw new Error("Docker command failed. Check Docker readiness with project-maker doctor; project files and volumes were retained.");return result.stdout.trim();}
if(action==="status")console.log(docker(["ps","--format","json"]));
else if(action==="down"){docker(["down"]);console.log("Stopped project-owned containers; database volume retained.");}
else{docker(["up","-d","--wait"]);const address=docker(["port","database","5432"]);const match=/^127\\.0\\.0\\.1:(\\d+)$/.exec(address);if(!match)throw new Error("Unexpected local PostgreSQL address");const url="postgresql://app:"+state.password+"@"+address+"/app";const env="DATABASE_URL="+url+"\\nBETTER_AUTH_SECRET="+state.secret+"\\n";const envPath=".project-maker/database.env";try{const existing=await readFile(envPath,"utf8");if(existing!==env)throw new Error("Database endpoint changed; preserve database.env and inspect Docker port mapping before updating it.");}catch(error){if(error.code!=="ENOENT")throw error;await writeFile(envPath,env,{flag:"wx",mode:0o600});}console.log("PostgreSQL is ready on "+address+". Configuration is in .project-maker/database.env; credentials were not printed. Run npm run db:migrate when feature modules require migrations.");}
`,
  };
}
