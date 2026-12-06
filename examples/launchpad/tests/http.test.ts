import { expect, it } from "vitest";
import { createApp } from "../server/app.js";
import { createRepository } from "../server/repository.js";
it("HTTP routes validate input and report missing tasks", async () => {
  const app = await createApp(await createRepository(":memory:"));
  try {
    app.get("/test-error", async () => { throw new Error("private database detail"); });
    const failure = await app.inject({method:"GET",url:"/test-error"});
    expect(failure.statusCode).toBe(500);
    expect(failure.json()).toEqual({error:"Unexpected server error."});
    expect((await app.inject({method:"GET",url:"/api"})).statusCode).toBe(404);
    expect((await app.inject({method:"POST",url:"/api/tasks",payload:{title:" "}})).statusCode).toBe(400);
    expect((await app.inject({method:"POST",url:"/api/tasks",payload:{title:42}})).statusCode).toBe(400);
    const created = await app.inject({method:"POST",url:"/api/tasks",payload:{title:"Build"}});
    expect(created.statusCode).toBe(201);
    const id = (created.json() as {id:string}).id;
    expect((await app.inject({method:"PATCH",url:"/api/tasks/"+id,payload:{completed:true}})).statusCode).toBe(200);
    expect((await app.inject({method:"PATCH",url:"/api/tasks/"+id,payload:{completed:"yes"}})).statusCode).toBe(400);
    expect((await app.inject({method:"DELETE",url:"/api/tasks/"+id})).statusCode).toBe(204);
    expect((await app.inject({method:"DELETE",url:"/api/tasks/"+id})).statusCode).toBe(404);
  } finally { await app.close(); }
});
