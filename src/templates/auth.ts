import type { FileMap } from "./types.js";
export const authMigration = `CREATE TABLE IF NOT EXISTS pm_owned_tasks (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE, title TEXT NOT NULL, completed BOOLEAN NOT NULL DEFAULT FALSE, created_at TIMESTAMPTZ NOT NULL DEFAULT now());\nCREATE INDEX IF NOT EXISTS pm_owned_tasks_owner ON pm_owned_tasks(owner_id,created_at);\n`;
export function authFiles(baseUrl: string, sharedClient: boolean): FileMap {
  return {
    "server/features/auth.ts": authSource(baseUrl),
    "server/features/auth.config.ts": `import { createAuth } from "./auth.js";\nimport { makePool } from "./pool.js";\nexport const auth = createAuth(makePool());\n`,
    "server/features/auth-routes.ts": routesSource.replaceAll(
      '"http://127.0.0.1:3001"',
      JSON.stringify(baseUrl),
    ),
    "migrations/001-owned-tasks.sql": authMigration,
    "src/auth-client.ts": `import { createAuthClient } from "better-auth/react";\n${sharedClient ? 'import { apiBase } from "./api.js";\n' : ""}export const authClient=createAuthClient(${sharedClient ? "{baseURL:apiBase}" : "{}"});\n`,
    "src/AuthGate.tsx": gateSource,
    "tests/auth.test.ts": integrationTests.replaceAll(
      '"http://127.0.0.1:3001"',
      JSON.stringify(baseUrl),
    ),
  };
}
function authSource(baseUrl: string): string {
  return `import { betterAuth } from "better-auth";
import type { Pool } from "./pool.js";
export function createAuth(pool: Pool) {
  const secret=process.env.BETTER_AUTH_SECRET;
  if(!secret||secret.length<32)throw new Error("BETTER_AUTH_SECRET must contain at least 32 random characters; db:up creates a local secret.");
  const value=process.env.BETTER_AUTH_URL ?? ${JSON.stringify(baseUrl)};const url=new URL(value);
  if(!["http:","https:"].includes(url.protocol)||url.username||url.password||url.origin!==value)throw new Error("BETTER_AUTH_URL must be an exact HTTP(S) origin without credentials.");
  if(process.env.NODE_ENV==="production"&&url.protocol!=="https:")throw new Error("Production authentication requires HTTPS.");
  const client=process.env.CLIENT_ORIGIN;const trustedOrigins=[url.origin];
  if(client){const origin=new URL(client);if(origin.origin!==client||origin.username||origin.password||!["http:","https:"].includes(origin.protocol))throw new Error("Invalid CLIENT_ORIGIN");trustedOrigins.push(client);}
  return betterAuth({database:pool as unknown as NonNullable<Parameters<typeof betterAuth>[0]>["database"],baseURL:value,secret,emailAndPassword:{enabled:true,minPasswordLength:12},trustedOrigins});
}
export type Auth=ReturnType<typeof createAuth>;
`;
}
const routesSource = `import { randomUUID } from "node:crypto";
import type { FastifyInstance,FastifyRequest } from "fastify";
import { fromNodeHeaders } from "better-auth/node";
import { normalizeTitle } from "../../shared/tasks.js";
import { createAuth, type Auth } from "./auth.js";
import { makePool, type Pool } from "./pool.js";
export async function sessionOwner(auth: Auth,request: FastifyRequest): Promise<string | undefined> {return (await auth.api.getSession({headers:fromNodeHeaders(request.headers)}))?.user.id;}
export async function registerAuth(app: FastifyInstance): Promise<{auth: Auth;pool: Pool}> {
  const pool=makePool();let auth: Auth;try{auth=createAuth(pool);}catch(error){await pool.end();throw error;}
  app.addHook("onClose",()=>pool.end());
  app.route({method:["GET","POST"],url:"/api/auth/*",handler:async(request,reply)=>{
    if(!request.url.startsWith("/api/auth/"))return reply.code(400).send({error:"Invalid auth path"});
    const base=process.env.BETTER_AUTH_URL ?? "http://127.0.0.1:3001";
    const target=new URL(request.url,base);const response=await auth.handler(new Request(target,{method:request.method,headers:fromNodeHeaders(request.headers),...(request.method==="POST"?{body:JSON.stringify(request.body)}:{})}));
    for(const [name,value] of response.headers)if(name!=="set-cookie")reply.header(name,value);
    const cookies=response.headers.getSetCookie();if(cookies.length)reply.header("set-cookie",cookies);
    return reply.code(response.status).send(await response.text());
  }});
  app.addHook("preHandler",async(request,reply)=>{
    if(request.method==="OPTIONS")return;
    if(!/^\\/api\\/(tasks|uploads)(?:\\/|$)/.test(request.routeOptions.url??""))return;
    const origin=request.headers.origin;const allowed=[process.env.BETTER_AUTH_URL ?? "http://127.0.0.1:3001",process.env.CLIENT_ORIGIN];
    if((origin&&!allowed.includes(origin))||(!["GET","HEAD"].includes(request.method)&&!origin))return reply.code(403).send({error:"Trusted origin required."});
    if(!await sessionOwner(auth,request))return reply.code(401).send({error:"Sign in to continue."});
  });
  const missingRow=():never=>{throw new Error("Database returned no inserted task");};
  const task=(row: Record<string,unknown>)=>({id:String(row.id),title:String(row.title),completed:Boolean(row.completed),createdAt:row.created_at instanceof Date?row.created_at.toISOString():String(row.created_at)});
  app.get("/api/me",async(request,reply)=>{const session=await auth.api.getSession({headers:fromNodeHeaders(request.headers)});return session?{user:session.user}:reply.code(401).send({error:"Sign in to continue."});});
  app.get("/api/tasks",async(request)=>{const owner=await sessionOwner(auth,request);return(await pool.query("SELECT * FROM pm_owned_tasks WHERE owner_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100",[owner])).rows.map(task);});
  app.post<{Body:{title:unknown}}>("/api/tasks",{schema:{body:{type:"object",required:["title"],additionalProperties:false,properties:{title:{type:"string",minLength:1,maxLength:200}}}}},async(request,reply)=>{let title:string;try{title=normalizeTitle(request.body.title);}catch{return reply.code(400).send({error:"Invalid title"});}const owner=await sessionOwner(auth,request);const result=await pool.query("INSERT INTO pm_owned_tasks(id,owner_id,title) VALUES ($1,$2,$3) RETURNING *",[randomUUID(),owner,title]);return reply.code(201).send(task(result.rows[0]??missingRow()));});
  app.patch<{Params:{id:string};Body:{completed:boolean}}>("/api/tasks/:id",{schema:{body:{type:"object",required:["completed"],additionalProperties:false,properties:{completed:{type:"boolean"}}}}},async(request,reply)=>{const result=await pool.query("UPDATE pm_owned_tasks SET completed=$1 WHERE id=$2 AND owner_id=$3 RETURNING *",[request.body.completed,request.params.id,await sessionOwner(auth,request)]);return result.rows[0]?task(result.rows[0]):reply.code(404).send({error:"Task not found."});});
  app.delete<{Params:{id:string}}>("/api/tasks/:id",async(request,reply)=>{const result=await pool.query("DELETE FROM pm_owned_tasks WHERE id=$1 AND owner_id=$2 RETURNING id",[request.params.id,await sessionOwner(auth,request)]);return result.rowCount===1?reply.code(204).send():reply.code(404).send({error:"Task not found."});});
  return {auth,pool};
}
`;
const gateSource = `"use client";
import { useState, type ReactNode, type FormEvent } from "react";
import { authClient } from "./auth-client.js";
export function AuthGate({children}: {children: ReactNode}) {
  const session=authClient.useSession();const [email,setEmail]=useState("");const [password,setPassword]=useState("");const [name,setName]=useState("");const [signup,setSignup]=useState(false);const [busy,setBusy]=useState(false);const [error,setError]=useState("");
  async function submit(event: FormEvent){event.preventDefault();if(busy)return;setBusy(true);setError("");try{const result=signup?await authClient.signUp.email({email,password,name}):await authClient.signIn.email({email,password});if(result.error)throw new Error(result.error.message??"Unable to sign in.");setPassword("");await session.refetch();}catch(reason){setError(reason instanceof Error?reason.message:"Unable to sign in.");}finally{setBusy(false);}}
  if(session.isPending)return <p role="status">Opening your workspace…</p>;
  if(session.data)return <><button type="button" onClick={()=>void authClient.signOut().then(()=>session.refetch())}>Sign out</button>{children}</>;
  return <main className="auth-panel"><form onSubmit={event=>void submit(event)}><h1>{signup?"Make yourself at home.":"Welcome back."}</h1><p>Sign in to your workspace.</p>{signup&&<label>Your name<input required value={name} onChange={event=>setName(event.target.value)} autoComplete="name"/></label>}<label>Email<input required type="email" value={email} onChange={event=>setEmail(event.target.value)} autoComplete="email"/></label><label>Password<input required type="password" minLength={12} value={password} onChange={event=>setPassword(event.target.value)} autoComplete={signup?"new-password":"current-password"}/></label>{error&&<p role="alert">{error}</p>}<button disabled={busy} type="submit">{busy?"Opening…":signup?"Create account":"Sign in"}</button><button type="button" disabled={busy} onClick={()=>{setSignup(!signup);setError("");}}>{signup?"I already have an account":"Create an account"}</button></form></main>;
}
`;
const integrationTests = `import {randomUUID} from "node:crypto";
import {describe,expect,it} from "vitest";
import {createApp} from "../server/app.js";
import {makePool} from "../server/features/pool.js";
describe.skipIf(!process.env.DATABASE_URL)("real auth and tenant isolation",()=>{it("signs in two users, isolates tasks and preserves session cookies",async()=>{
  const app=await createApp();const users:string[]=[];const base=process.env.CLIENT_ORIGIN??process.env.BETTER_AUTH_URL??"http://127.0.0.1:3001";
  const register=async()=>{const response=await app.inject({method:"POST",url:"/api/auth/sign-up/email",headers:{origin:base},payload:{name:"Probe",email:randomUUID()+"@example.test",password:randomUUID()+randomUUID()}});expect(response.statusCode).toBe(200);users.push(response.json().user.id);const cookies=response.headers["set-cookie"];return(Array.isArray(cookies)?cookies:[String(cookies)]).map(value=>value.split(";")[0]).join("; ");};
  try{expect((await app.inject({url:"/api/tasks"})).statusCode).toBe(401);expect([401,404]).toContain((await app.inject({url:"/api/%74asks"})).statusCode);const a=await register();const b=await register();const first=await app.inject({method:"POST",url:"/api/tasks",headers:{cookie:a,origin:base},payload:{title:"Private task"}});expect(first.statusCode).toBe(201);const id=first.json().id;expect((await app.inject({url:"/api/tasks",headers:{cookie:b}})).json()).toEqual([]);expect((await app.inject({method:"DELETE",url:"/api/tasks/"+id,headers:{cookie:b,origin:base}})).statusCode).toBe(404);expect((await app.inject({method:"PATCH",url:"/api/tasks/"+id,headers:{cookie:a,origin:base},payload:{completed:true}})).statusCode).toBe(200);expect((await app.inject({method:"POST",url:"/api/tasks",headers:{cookie:a,origin:"https://invalid.example"},payload:{title:"Bad origin"}})).statusCode).toBe(403);}finally{await app.close();const pool=makePool();try{for(const id of users)await pool.query('DELETE FROM "user" WHERE id=$1',[id]);}finally{await pool.end();}}
},30000);});
`;
