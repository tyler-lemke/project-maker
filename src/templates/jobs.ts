import type { FileMap } from "./types.js";
export function jobFiles(): FileMap {
  return {
    "server/features/pool.ts": poolSource,
    "server/features/jobs.ts": jobsSource,
    "server/features/worker.ts": workerSource,
    "server/features/enqueue.ts": enqueueSource,
    "server/features/migrate.ts": `import { makePool } from "./pool.js";\nconst pool=makePool();try {await pool.query(${JSON.stringify(jobsMigration)});}finally {await pool.end();}\n`,
    "migrations/002-jobs.sql": jobsMigration,
    "tests/jobs.test.ts": jobsTest,
  };
}
export const poolSource = `import { createRequire } from "node:module";
export interface Pool {query<T extends Record<string,unknown> = Record<string,unknown>>(sql: string,values?: unknown[]): Promise<{rows: T[];rowCount: number | null}>;end(): Promise<void>;on(event: "error",listener: (error: Error) => void): void}
export function makePool(): Pool {
  const value=process.env.DATABASE_URL;if(!value)throw new Error("DATABASE_URL is required for server feature modules. Run npm run db:up or configure PostgreSQL.");
  const url=new URL(value);if(!["postgres:","postgresql:"].includes(url.protocol))throw new Error("DATABASE_URL must use PostgreSQL.");
  const module=createRequire(import.meta.url)("pg") as {Pool: new (options: {connectionString: string;max: number;connectionTimeoutMillis: number;statement_timeout: number}) => Pool};
  const pool=new module.Pool({connectionString:value,max:10,connectionTimeoutMillis:5000,statement_timeout:10000});
  pool.on("error",()=>console.error("PostgreSQL pool reported an error; inspect database readiness."));return pool;
}
`;
export const jobsMigration = `CREATE TABLE IF NOT EXISTS pm_jobs (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind = 'echo'), payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','completed','dead')),
  attempts INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL DEFAULT 5,
  available_at TIMESTAMPTZ NOT NULL DEFAULT now(), locked_until TIMESTAMPTZ,
  lease_token TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), completed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS pm_jobs_available ON pm_jobs(status, available_at);
CREATE TABLE IF NOT EXISTS pm_job_results (job_id TEXT PRIMARY KEY REFERENCES pm_jobs(id), result JSONB NOT NULL);
`;
const jobsSource = `import { randomUUID } from "node:crypto";
import type { Pool } from "./pool.js";
export interface Job extends Record<string,unknown> {id: string;kind: "echo";payload: {message: string};lease_token: string;attempts: number}
export async function enqueue(pool: Pool,message: string): Promise<string> {if(!message.trim()||message.length>200)throw new Error("Use a message of 1–200 characters.");const id=randomUUID();await pool.query("INSERT INTO pm_jobs(id,kind,payload) VALUES ($1,'echo',$2::jsonb)",[id,JSON.stringify({message:message.trim()})]);return id;}
export async function claim(pool: Pool,id?: string): Promise<Job | undefined> {
  await pool.query("UPDATE pm_jobs SET status='dead',lease_token=NULL WHERE status='running' AND locked_until<now() AND attempts>=max_attempts AND ($1::text IS NULL OR id=$1)",[id??null]);
  const rows=await pool.query<Job>("WITH candidate AS (SELECT id FROM pm_jobs WHERE ((status='queued' AND available_at<=now()) OR (status='running' AND locked_until<now())) AND attempts<max_attempts AND ($2::text IS NULL OR id=$2) ORDER BY available_at,created_at FOR UPDATE SKIP LOCKED LIMIT 1) UPDATE pm_jobs j SET status='running',attempts=j.attempts+1,lease_token=$1,locked_until=now()+interval '30 seconds' FROM candidate WHERE j.id=candidate.id RETURNING j.*",[randomUUID(),id??null]);return rows.rows[0];
}
export async function complete(pool: Pool,job: Job,result: unknown): Promise<boolean> {
  const response=await pool.query("WITH valid AS (SELECT id FROM pm_jobs WHERE id=$1 AND lease_token=$2 AND status='running' AND locked_until>now() FOR UPDATE), effect AS (INSERT INTO pm_job_results(job_id,result) SELECT id,$3::jsonb FROM valid ON CONFLICT(job_id) DO NOTHING) UPDATE pm_jobs j SET status='completed',completed_at=now(),lease_token=NULL,locked_until=NULL FROM valid WHERE j.id=valid.id RETURNING j.id",[job.id,job.lease_token,JSON.stringify(result)]);return response.rowCount===1;
}
export async function retry(pool: Pool,job: Job): Promise<void> {await pool.query("UPDATE pm_jobs SET status=CASE WHEN attempts>=max_attempts THEN 'dead' ELSE 'queued' END,available_at=now()+($3*interval '1 second'),lease_token=NULL,locked_until=NULL WHERE id=$1 AND lease_token=$2 AND status='running'",[job.id,job.lease_token,Math.min(60,2**job.attempts)]);}
`;
const workerSource = `import { setTimeout as delay } from "node:timers/promises";
import { makePool } from "./pool.js";
import { claim,complete,retry } from "./jobs.js";
const pool=makePool();let stopping=false;const controller=new AbortController();
const stop=()=>{stopping=true;controller.abort();};process.once("SIGINT",stop);process.once("SIGTERM",stop);
try {while(!stopping){const job=await claim(pool);if(!job){try{await delay(500,undefined,{signal:controller.signal});}catch{ /* Shutdown breaks the idle wait. */ }continue;}try{if(job.kind!=="echo"||typeof job.payload.message!=="string")throw new Error("Invalid job");const committed=await complete(pool,job,{message:job.payload.message,handledAt:new Date().toISOString()});if(!committed)console.error("Job lease lost; result was not committed.");}catch{await retry(pool,job);console.error("Job failed; retry/dead-letter state was persisted.");}}}finally{await pool.end();process.off("SIGINT",stop);process.off("SIGTERM",stop);}
`;
const enqueueSource = `import { makePool } from "./pool.js";\nimport { enqueue } from "./jobs.js";\nconst pool=makePool();try {console.log(await enqueue(pool,process.argv.slice(2).join(" ")));}finally {await pool.end();}\n`;

const jobsTest = `import {describe,expect,it} from "vitest";
import {makePool} from "../server/features/pool.js";
import {enqueue,claim,complete,retry} from "../server/features/jobs.js";
describe.skipIf(!process.env.DATABASE_URL)("real durable jobs",()=>{it("fences expired leases, allows one concurrent claimant and commits one result",async()=>{
const pool=makePool();const id=await enqueue(pool,"Durable probe");
try{const claims=await Promise.all([claim(pool,id),claim(pool,id)]);const first=claims.find(Boolean);if(!first)throw new Error("No worker claimed the probe job");expect(claims.filter(Boolean)).toHaveLength(1);await pool.query("UPDATE pm_jobs SET locked_until=now()-interval '1 second' WHERE id=$1",[id]);const second=await claim(pool,id);expect(second).toBeDefined();if(!second)throw new Error("No worker reclaimed the probe job");expect(await complete(pool,first,{obsolete:true})).toBe(false);expect(await complete(pool,second,{ok:true})).toBe(true);expect(await complete(pool,second,{duplicate:true})).toBe(false);expect((await pool.query("SELECT * FROM pm_job_results WHERE job_id=$1",[id])).rows).toHaveLength(1);expect(await claim(pool,id)).toBeUndefined();
}finally{await pool.query("DELETE FROM pm_job_results WHERE job_id=$1",[id]);await pool.query("DELETE FROM pm_jobs WHERE id=$1",[id]);await pool.end();}
},30000);it("persists retry and dead-letter state",async()=>{const pool=makePool();const id=await enqueue(pool,"Retry probe");try{await pool.query("UPDATE pm_jobs SET max_attempts=1 WHERE id=$1",[id]);const job=await claim(pool,id);expect(job).toBeDefined();if(!job)throw new Error("No worker claimed the retry job");await retry(pool,job);expect((await pool.query("SELECT status FROM pm_jobs WHERE id=$1",[id])).rows[0]?.status).toBe("dead");expect(await claim(pool,id)).toBeUndefined();}finally{await pool.query("DELETE FROM pm_jobs WHERE id=$1",[id]);await pool.end();}},30000);});
`;
