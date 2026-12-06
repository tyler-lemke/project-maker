import type { FileMap } from "./types.js";
export const uploadsMigration = `CREATE TABLE IF NOT EXISTS pm_uploads (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE, filename TEXT NOT NULL, mime TEXT NOT NULL, bytes INTEGER NOT NULL CHECK (bytes BETWEEN 1 AND 1048576), created_at TIMESTAMPTZ NOT NULL DEFAULT now());\nCREATE INDEX IF NOT EXISTS pm_uploads_owner ON pm_uploads(owner_id,created_at);\n`;
export function uploadFiles(): FileMap {
  return {
    "server/features/uploads.ts": uploadSource,
    "migrations/003-uploads.sql": uploadsMigration,
    "tests/uploads.test.ts": uploadsTest,
  };
}
const uploadSource = `import { createHmac,randomUUID,timingSafeEqual } from "node:crypto";
import {lstat,mkdir,open,readFile,unlink} from "node:fs/promises";
import {join,resolve} from "node:path";
import type { FastifyInstance } from "fastify";
import {sessionOwner} from "./auth-routes.js";
import type {Auth} from "./auth.js";
import type {Pool} from "./pool.js";
interface Upload extends Record<string,unknown> {id:string;owner_id:string;filename:string;mime:string;bytes:number;created_at:Date}
const missingRow=():never=>{throw new Error("Database returned no uploaded file");};
const publicFile=(file:Upload)=>({id:file.id,filename:file.filename,mime:file.mime,bytes:file.bytes,createdAt:file.created_at});
function key(id:string):string {if(!/^[a-f0-9-]{36}$/.test(id))throw new Error("Invalid stored object ID");return id+".blob";}
function grant(id:string,owner:string,expiry:number):string {const payload=Buffer.from(JSON.stringify({id,owner,expiry})).toString("base64url");const secret=process.env.BETTER_AUTH_SECRET;if(!secret)throw new Error("Upload signing secret is missing");return payload+"."+createHmac("sha256",secret).update(payload).digest("base64url");}
function validGrant(value:unknown,id:string,owner:string):boolean {if(typeof value!=="string"||value.length>2048)return false;const parts=value.split(".");const payload=parts[0],signature=parts[1];if(parts.length!==2||!payload||!signature)return false;try{const input=JSON.parse(Buffer.from(payload,"base64url").toString("utf8")) as {id?:string;owner?:string;expiry?:number};if(input.id!==id||input.owner!==owner||typeof input.expiry=="number"||!Number.isSafeInteger(input.expiry)||input.expiry<Date.now()||input.expiry>Date.now()+60000)return false;const expected=Buffer.from(grant(id,owner,input.expiry),"utf8");const actual=Buffer.from(value,"utf8");return expected.length===actual.length&&timingSafeEqual(expected,actual);}catch{return false;}}
function decode(value:unknown,mime:unknown):Buffer {if(typeof value!=="string"||value.length>1400000||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value))throw new Error("Invalid base64 file");const data=Buffer.from(value,"base64");if(!data.length||data.length>1048576||data.toString("base64")!==value)throw new Error("Use a file of 1 byte–1 MiB");if(mime==="image/png"&&!data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))throw new Error("Invalid PNG signature");if(mime==="image/jpeg"&&!(data[0]===255&&data[1]===216&&data[2]===255))throw new Error("Invalid JPEG signature");if(mime==="text/plain"&&!Buffer.from(data.toString("utf8")).equals(data))throw new Error("Text must be UTF-8");if(!["text/plain","image/png","image/jpeg"].includes(String(mime)))throw new Error("Unsupported file type");return data;}
export async function registerUploads(app:FastifyInstance,pool:Pool,auth:Auth):Promise<void> {
  const root=resolve(process.env.UPLOAD_ROOT??"data/uploads");await mkdir(root,{recursive:true,mode:0o700});const directory=await lstat(root);if(!directory.isDirectory()||directory.isSymbolicLink())throw new Error("UPLOAD_ROOT must be a real application-owned directory");
  app.get("/api/uploads",async(request)=>{const result=await pool.query<Upload>("SELECT * FROM pm_uploads WHERE owner_id=$1 ORDER BY created_at DESC LIMIT 100",[await sessionOwner(auth,request)]);return result.rows.map(publicFile);});
  app.post<{Body:{filename:unknown;mime:unknown;data:unknown}}>("/api/uploads",{schema:{body:{type:"object",required:["filename","mime","data"],additionalProperties:false,properties:{filename:{type:"string",minLength:1,maxLength:120},mime:{type:"string",enum:["text/plain","image/png","image/jpeg"]},data:{type:"string",maxLength:1400000}}}}},async(request,reply)=>{
    let data:Buffer;try{data=decode(request.body.data,request.body.mime);if(typeof request.body.filename!=="string"||!/^[- A-Za-z0-9_.]{1,120}$/.test(request.body.filename))throw new Error("Use a plain filename");}catch{return reply.code(400).send({error:"Invalid filename, type or file size (maximum 1 MiB)."});}
    const id=randomUUID();const path=join(root,key(id));const handle=await open(path,"wx",0o600);const original=await handle.stat();
    try {await handle.writeFile(data);await handle.sync();await handle.close();const result=await pool.query<Upload>("INSERT INTO pm_uploads(id,owner_id,filename,mime,bytes) VALUES ($1,$2,$3,$4,$5) RETURNING *",[id,await sessionOwner(auth,request),request.body.filename,request.body.mime,data.length]);return reply.code(201).send(publicFile(result.rows[0]??missingRow()));}
    catch(error){await handle.close().catch(()=>{});// A lost database response may follow a committed INSERT. Only remove a blob after proving metadata absent.
      const absent=await pool.query("SELECT id FROM pm_uploads WHERE id=$1",[id]).then(result=>result.rows.length===0,()=>false);const current=await lstat(path).catch(()=>undefined);if(absent&&current?.ino===original.ino&&current.dev===original.dev)await unlink(path);throw error;}
  });
  app.get<{Params:{id:string}}>("/api/uploads/:id",async(request,reply)=>{const owner=await sessionOwner(auth,request);const result=await pool.query<Upload>("SELECT * FROM pm_uploads WHERE id=$1 AND owner_id=$2",[request.params.id,owner]);const file=result.rows[0];if(!file||!owner)return reply.code(404).send({error:"File not found."});return {...publicFile(file),download:"/api/uploads/"+file.id+"/download?grant="+encodeURIComponent(grant(file.id,owner,Date.now()+60000))};});
  app.get<{Params:{id:string};Querystring:{grant?:string}}>("/api/uploads/:id/download",async(request,reply)=>{const owner=await sessionOwner(auth,request);if(!owner||!validGrant(request.query.grant,request.params.id,owner))return reply.code(403).send({error:"Download grant is invalid or expired."});const result=await pool.query<Upload>("SELECT * FROM pm_uploads WHERE id=$1 AND owner_id=$2",[request.params.id,owner]);const file=result.rows[0];if(!file)return reply.code(404).send({error:"File not found."});const path=join(root,key(file.id));const stat=await lstat(path);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size!==file.bytes)throw new Error("Stored file failed its integrity checks");return reply.header("Cache-Control","private, no-store").header("X-Content-Type-Options","nosniff").header("Content-Disposition","attachment; filename="+JSON.stringify(file.filename)).type(file.mime).send(await readFile(path));});
}
`;
const uploadsTest = `import {randomUUID} from "node:crypto";
import {mkdtemp,readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {describe,expect,it} from "vitest";
import {createApp} from "../server/app.js";
import {makePool} from "../server/features/pool.js";
describe.skipIf(!process.env.DATABASE_URL)("real upload ownership",()=>{it("checks limits, tenant access, signed expiry and persisted bytes",async()=>{
  const previous=process.env.UPLOAD_ROOT;const directory=await mkdtemp(join(tmpdir(),"pm-upload-probe-"));process.env.UPLOAD_ROOT=directory;
  let app=await createApp();const users:string[]=[];const base=process.env.CLIENT_ORIGIN??process.env.BETTER_AUTH_URL??"http://127.0.0.1:3001";
  const register=async()=>{const response=await app.inject({method:"POST",url:"/api/auth/sign-up/email",headers:{origin:base},payload:{name:"Upload probe",email:randomUUID()+"@example.test",password:randomUUID()+randomUUID()}});expect(response.statusCode).toBe(200);users.push(response.json().user.id);const values=response.headers["set-cookie"];return(Array.isArray(values)?values:[String(values)]).map(v=>v.split(";")[0]).join("; ");};
  try{const a=await register();const b=await register();const bytes=Buffer.from("A durable private file.");const payload={filename:"notes.txt",mime:"text/plain",data:bytes.toString("base64")};const created=await app.inject({method:"POST",url:"/api/uploads",headers:{cookie:a,origin:base},payload});expect(created.statusCode).toBe(201);const id=created.json().id;
    expect((await app.inject({method:"POST",url:"/api/uploads",headers:{cookie:a,origin:base},payload:{...payload,filename:"../escape"}})).statusCode).toBe(400);
    expect((await app.inject({method:"POST",url:"/api/uploads",headers:{cookie:a,origin:base},payload:{...payload,data:Buffer.alloc(1048577).toString("base64")}})).statusCode).toBe(400);
    expect((await app.inject({url:"/api/uploads/"+id,headers:{cookie:b}})).statusCode).toBe(404);
    const metadata=await app.inject({url:"/api/uploads/"+id,headers:{cookie:a}});const download=metadata.json().download;expect((await app.inject({url:download,headers:{cookie:b}})).statusCode).toBe(403);expect((await app.inject({url:download+"x",headers:{cookie:a}})).statusCode).toBe(403);
    await app.close();app=await createApp();const result=await app.inject({url:download,headers:{cookie:a}});expect(result.statusCode).toBe(200);expect(result.rawPayload).toEqual(bytes);expect(await readFile(join(directory,id+".blob"))).toEqual(bytes);
    const expired=Buffer.from(JSON.stringify({id,owner:users[0],expiry:Date.now()-1000})).toString("base64url")+".invalid";expect((await app.inject({url:"/api/uploads/"+id+"/download?grant="+expired,headers:{cookie:a}})).statusCode).toBe(403);
  }finally{await app.close();if(previous===undefined)delete process.env.UPLOAD_ROOT;else process.env.UPLOAD_ROOT=previous;const pool=makePool();try{for(const id of users)await pool.query('DELETE FROM "user" WHERE id=$1',[id]);}finally{await pool.end();}}
},30000);});\n`;
