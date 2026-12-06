import { titleOf } from "../domain/profile.js";
import type { FileMap, TemplateContext } from "./types.js";
import { jsonFile } from "./types.js";

export function browserFiles(ctx: TemplateContext): FileMap {
  const web = ctx.recommendation.profile.app === "web";
  const title = titleOf(ctx.recommendation.profile.name);
  const source = web
    ? `import { normalizeTitle, parseTasks, type Task } from "../shared/tasks.js";
async function request(path: string, options?: RequestInit): Promise<unknown> {
  const response = await fetch("/api/tasks" + path, { ...options, headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error("Request failed (" + response.status + "). Check your connection and retry.");
  return response.status === 204 ? undefined : response.json();
}
export const loadTasks = async (): Promise<Task[]> => parseTasks(await request(""));
export const addTask = async (title: string): Promise<void> => { await request("", { method: "POST", body: JSON.stringify({ title: normalizeTitle(title) }) }); };
export const completeTask = async (id: string, completed: boolean): Promise<void> => { await request("/" + encodeURIComponent(id), { method: "PATCH", body: JSON.stringify({ completed }) }); };
export const removeTask = async (id: string): Promise<void> => { await request("/" + encodeURIComponent(id), { method: "DELETE" }); };
`
    : `import { createTask, parseTasks, updateTask, type Task } from "../shared/tasks.js";
const key = ${JSON.stringify(ctx.recommendation.profile.name + ":tasks")};
export async function loadTasks(): Promise<Task[]> { const saved = localStorage.getItem(key); return saved === null ? [] : parseTasks(JSON.parse(saved)); }
const save = (tasks: Task[]) => localStorage.setItem(key, JSON.stringify(tasks));
export async function addTask(title: string): Promise<void> { const tasks = await loadTasks(); save([createTask(title, crypto.randomUUID(), new Date().toISOString()), ...tasks]); }
export async function completeTask(id: string, completed: boolean): Promise<void> { const tasks = await loadTasks(); if (!tasks.some((t) => t.id === id)) throw new Error("Task not found."); save(tasks.map((t) => t.id === id ? updateTask(t, completed) : t)); }
export async function removeTask(id: string): Promise<void> { const tasks = await loadTasks(); if (!tasks.some((t) => t.id === id)) throw new Error("Task not found."); save(tasks.filter((t) => t.id !== id)); }
`;
  return {
    "index.html": `<!doctype html>\n<html lang="en"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width, initial-scale=1.0"/><meta name="theme-color" content="#111210"/><meta name="description" content="A little space for your next big idea."/><title>${title}</title></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>\n`,
    "src/main.tsx": `import { StrictMode } from "react";\nimport { createRoot } from "react-dom/client";\nimport { App } from "./App.js";\nimport "./styles.css";\nconst root = document.getElementById("root");\nif (!root) throw new Error("Application root missing.");\ncreateRoot(root).render(<StrictMode><App /></StrictMode>);\n`,
    "src/storage.ts": source,
    "src/App.tsx": `import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import type { Task } from "../shared/tasks.js";
import { loadTasks, addTask, completeTask, removeTask } from "./storage.js";

export function App() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [title, setTitle] = useState("");
  const [pending, setPending] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<"all" | "active" | "done">("all");
  useEffect(() => { let active = true; loadTasks().then((items) => { if (active) { setTasks(items); setReady(true); } }).catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : "Unable to load tasks."); }); return () => { active = false; }; }, []);
  async function run(action: () => Promise<void>) {
    setPending(true); setError("");
    try { await action(); setTasks(await loadTasks()); } catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to save. Retry when connected."); }
    finally { setPending(false); }
  }
  function submit(event: FormEvent) { event.preventDefault(); if (!title.trim() || pending || !ready) return; void run(async () => { await addTask(title); setTitle(""); }); }
  const complete = tasks.filter((task) => task.completed).length;
  const visible = tasks.filter((task) => filter === "all" || (filter === "done" ? task.completed : !task.completed));
  return <div className="app-shell">
    <aside className="sidebar"><a className="brand" href="/" aria-label="Home"><span className="brand-mark">◈</span>${title}</a><div className="nav-label">YOUR SPACE</div><div className="nav-item active"><span>▦</span> Workspace <span className="nav-dot" /></div><div className="sidebar-bottom"><span className="avatar">${title.slice(0, 1)}</span><div>Your next chapter<small>One good idea at a time</small></div></div></aside>
    <main><header className="topbar"><span>Workspace <span className="crumb">/ Overview</span></span><span className="status-pill"><i /> Ready to build</span></header>
      <div className="content"><div className="eyebrow">A LITTLE STRUCTURE. A LOT OF POSSIBILITY.</div><div className="heading-row"><div><h1>Good things start here<span>.</span></h1><p>A clear space to capture your next move and make it happen.</p></div><span className="date-label">YOUR WORKSPACE</span></div>
      <section className="stats" aria-label="Progress"><article><span>In your workspace</span><strong>{tasks.length.toString().padStart(2,"0")}</strong><small>Ideas with somewhere to go</small></article><article><span>Moving forward</span><strong>{(tasks.length-complete).toString().padStart(2,"0")}</strong><small>One step closer to done</small></article><article className="accent-stat"><span>Made it happen</span><strong>{complete.toString().padStart(2,"0")}<span>↗</span></strong><small>Small wins add up</small></article></section>
      <section className="workspace-card"><div className="card-top"><div><h2>Your next moves</h2><p>Less noise. More progress.</p></div><span className="card-badge">${web ? "Saved to your workspace" : "Saved on this device"}</span></div>
      <form onSubmit={submit} className="add-form"><label className="sr-only" htmlFor="task-title">New task</label><span aria-hidden="true">＋</span><input id="task-title" placeholder="What would you like to make happen?" value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} disabled={!ready || pending}/><button type="submit" disabled={!ready || pending || !title.trim()}>{pending ? "Saving…" : "Add a task"} <span aria-hidden="true">↗</span></button></form>
      {error && <div className="error" role="alert">{error} {!ready && <button type="button" onClick={() => window.location.reload()}>Retry loading</button>}</div>}
      <div className="filters" aria-label="Filter tasks">{(["all","active","done"] as const).map((value) => <button key={value} aria-pressed={filter===value} className={filter===value?"selected":""} onClick={() => setFilter(value)}>{value === "all" ? "All tasks" : value === "active" ? "In progress" : "Completed"}</button>)}<span>{visible.length} items</span></div>
      {!ready && !error ? <div className="empty" role="status">Opening your workspace…</div> : visible.length === 0 ? <div className="empty"><div className="empty-icon">◇</div><h3>A little room for possibility.</h3><p>{tasks.length ? "Nothing in this view. Try another filter." : "Add your first task. Your next chapter starts with a small step."}</p></div> : <ul className="task-list">{visible.map((task) => <li key={task.id} className={task.completed?"completed":""}><input aria-label={"Complete " + task.title} type="checkbox" checked={task.completed} disabled={pending} onChange={() => void run(() => completeTask(task.id,!task.completed))}/><span>{task.title}</span><small>{task.completed?"Done":"In progress"}</small><button aria-label={"Delete " + task.title} disabled={pending} onClick={() => void run(() => removeTask(task.id))}>×</button></li>)}</ul>}
      <div className="card-footer"><span><i /> Every small step counts.</span><span>Make something you care about.</span></div></section>
      <footer className="page-footer"><span>${title} · Your space to make progress.</span><span>Built for what's next <span className="star">✳</span></span></footer></div>
    </main></div>;
}
`,
    "src/styles.css": browserCss,
    "vite.config.ts": `import { defineConfig } from "vite";\nimport react from "@vitejs/plugin-react";\nexport default defineConfig({ plugins: [react()], build: { outDir: "dist/web" }, server: { host: "127.0.0.1"${web ? ', proxy: { "/api": "http://127.0.0.1:3001" }' : ""} } });\n`,
    "tsconfig.json": jsonFile({
      compilerOptions: {
        target: "ES2023",
        lib: ["ES2023", "DOM", "DOM.Iterable"],
        module: "ESNext",
        moduleResolution: "Bundler",
        jsx: "react-jsx",
        strict: true,
        noUncheckedIndexedAccess: true,
        esModuleInterop: true,
        skipLibCheck: true,
        resolveJsonModule: true,
        noEmit: true,
        types: ["node", "vite/client"],
      },
      include: [
        "shared",
        "src",
        "server",
        "services",
        "tests",
        "vite.config.ts",
        "vitest.config.ts",
      ],
    }),
    ...(web
      ? {
          "tsconfig.server.json": jsonFile({
            compilerOptions: {
              target: "ES2023",
              lib: ["ES2023"],
              module: "NodeNext",
              moduleResolution: "NodeNext",
              strict: true,
              noUncheckedIndexedAccess: true,
              esModuleInterop: true,
              skipLibCheck: true,
              noEmit: false,
              outDir: "dist",
              rootDir: ".",
              types: ["node"],
            },
            include: ["server", "services", "shared"],
          }),
        }
      : {}),
  };
}

const browserCss = `:root{font-family:Inter,ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#ebebe5;background:#111210;font-synthesis:none;font-weight:400}*{box-sizing:border-box}body{margin:0}button,input{font:inherit}button{cursor:pointer}button:disabled{opacity:.45;cursor:default}button:focus-visible,a:focus-visible,input:focus-visible{outline:2px solid #dfba70;outline-offset:4px}a{color:inherit;text-decoration:none}.app-shell{display:flex;min-height:100vh}.sidebar{width:238px;border-right:1px solid #292b25;padding:32px 23px;display:flex;flex-direction:column;position:fixed;inset:0 auto 0 0;background:#151612}.brand{font-size:17px;letter-spacing:-.4px;font-weight:650;display:flex;align-items:center;gap:10px}.brand-mark{color:#e7ba66;font-size:31px}.nav-label{font-size:10px;letter-spacing:1.7px;color:#6b6f63;margin:52px 10px 15px}.nav-item{display:flex;align-items:center;gap:12px;padding:13px 12px;border:1px solid #34362b;background:#24271e;border-radius:6px;font-size:13px;color:#eee8d5}.nav-item>span:first-child{color:#c8c79b;font-size:20px}.nav-dot{width:5px;height:5px;border-radius:50%;background:#dab164;margin-left:auto}.sidebar-bottom{margin-top:auto;display:flex;align-items:center;gap:10px;border-top:1px solid #292c24;padding-top:22px;font-size:11px;color:#c7cabc}.avatar{background:#333829;border:1px solid #50593a;width:33px;height:33px;display:grid;place-items:center;border-radius:50%;color:#d6dfb8;font-size:14px}.sidebar-bottom small{display:block;font-size:10px;color:#73796a;margin-top:5px}main{width:calc(100% - 238px);margin-left:238px}.topbar{height:77px;padding:0 48px;display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid #272a23;font-size:12px;color:#c4c7bd}.crumb{color:#73786a;margin-left:12px}.status-pill{padding:7px 10px;border:1px solid #33382d;border-radius:20px;font-size:10px;color:#bdc4ae;display:flex;gap:6px;align-items:center}i{width:5px;height:5px;border-radius:50%;background:#a6be87;display:inline-block}.content{max-width:1160px;margin:0 auto;padding:58px 48px 20px}.eyebrow{font-size:10px;letter-spacing:2px;color:#b8a57d}.heading-row{display:flex;align-items:center;justify-content:space-between;margin-top:14px}h1{font-size:clamp(25px,3.05vw,43px);font-weight:450;letter-spacing:-1.5px;line-height:1.16;margin:0}h1 span{color:#dcb267}.heading-row p{font-size:13px;color:#868d7c;margin:16px 0 0;line-height:1.6}.date-label{font-size:9px;letter-spacing:1.8px;color:#747c68;border-left:1px solid #34372d;padding-left:17px}.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:18px;margin:37px 0 29px}.stats article{padding:22px 24px;border:1px solid #33362c;background:#1a1c17;border-radius:9px}.stats article>span{font-size:11px;color:#a7ad9d}.stats strong{display:block;font-size:38px;font-weight:400;letter-spacing:-1px;margin:18px 0 12px}.stats small{font-size:10px;color:#747d68}.stats .accent-stat{background:linear-gradient(130deg,#252a1e,#1a1d16);border-color:#4a5237}.accent-stat strong{color:#d5dfb8;display:flex;justify-content:space-between}.accent-stat strong span{font-size:27px;color:#788c57}.workspace-card{border:1px solid #34362d;border-radius:10px;background:#191b16;overflow:hidden}.card-top{display:flex;align-items:center;justify-content:space-between;padding:25px 27px 24px}h2{font-size:16px;font-weight:500;letter-spacing:-.2px;margin:0}.card-top p{font-size:11px;color:#7c856f;margin:9px 0 0}.card-badge{font-size:9px;color:#929b85;padding:6px 8px;border:1px solid #363d2c;border-radius:4px}.add-form{display:flex;gap:12px;align-items:center;margin:0 27px 26px;padding:8px 8px 8px 14px;border:1px solid #424337;border-radius:6px;background:#121410}.add-form>span{font-size:20px;color:#717d60}.add-form input{color:#e1e7d5;border:none;background:transparent;font-size:12px;flex:1;min-width:0;padding:9px 0;outline-offset:0}.add-form input::placeholder{color:#747c68}.add-form button{background:#e1b969;color:#242218;border:1px solid #e1b969;border-radius:4px;padding:10px 14px;font-size:11px;font-weight:600;white-space:nowrap}.add-form button span{margin-left:13px}.filters{display:flex;gap:5px;align-items:center;border-top:1px solid #2d3225;border-bottom:1px solid #2d3225;padding:12px 27px;background:#171914}.filters button{color:#818b72;font-size:10px;border:0;background:transparent;padding:8px 10px;border-radius:4px}.filters button.selected{color:#dcdfd2;background:#2e3427}.filters>span{font-size:10px;color:#6f7d5e;margin-left:auto}.empty{padding:45px 20px 51px;text-align:center;color:#8c977c}.empty-icon{width:47px;height:47px;margin:0 auto 18px;border:1px solid #3c4730;border-radius:12px;background:#242c1e;color:#aab895;display:grid;place-items:center;font-size:30px}.empty h3{font-size:14px;font-weight:450;color:#c2cbb7;margin:0 0 12px}.empty p{font-size:11px;color:#778567;margin:0;line-height:1.6}.task-list{margin:0;list-style:none;padding:0 27px}.task-list li{padding:19px 0;border-bottom:1px solid #2c3225;display:flex;align-items:center;gap:14px;font-size:13px}.task-list input{accent-color:#d9b36c;width:17px;height:17px}.task-list li>span{flex:1;overflow-wrap:anywhere}.task-list .completed>span{text-decoration:line-through;color:#77816c}.task-list small{font-size:9px;background:#2b3222;color:#aebd96;padding:5px 8px;border-radius:4px}.task-list button{border:0;background:transparent;color:#78876a;font-size:21px;padding:4px 10px}.card-footer{padding:15px 27px;border-top:1px solid #303629;display:flex;justify-content:space-between;color:#728163;font-size:9px}.card-footer i{margin-right:7px;width:4px;height:4px}.page-footer{display:flex;justify-content:space-between;padding:26px 0;font-size:9px;color:#5d6b4f}.star{color:#a89d76;margin-left:5px}.error{margin:0 27px 20px;color:#e8b8a3;background:#35291f;border:1px solid #654534;border-radius:5px;font-size:12px;padding:12px}.error button{margin-left:12px;color:inherit;background:transparent;border:1px solid #98775b;border-radius:4px}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap}
@media(min-width:1500px){.content{padding-top:75px}}@media(max-width:1000px){.sidebar{width:190px;padding:28px 17px}.brand{font-size:14px}main{margin-left:190px;width:calc(100% - 190px)}.content{padding:38px 28px 20px}.topbar{padding:0 28px}.date-label{display:none}.stats{gap:10px}.stats article{padding:18px}}@media(max-width:700px){.sidebar{display:none}main{margin:0;width:100%}.topbar{height:65px;padding:0 21px}.content{padding:32px 20px 20px}h1{letter-spacing:-.9px;font-size:29px}.heading-row p{font-size:12px}.eyebrow{font-size:8px;letter-spacing:1.6px}.stats{gap:8px;margin-top:25px}.stats article{padding:15px 11px}.stats article>span{font-size:9px}.stats strong{font-size:29px;margin:15px 0 8px}.stats small{font-size:8px;line-height:1.6;display:block}.card-top{padding:21px 18px}.card-badge{display:none}.add-form{margin:0 18px 20px;gap:8px}.add-form input{font-size:11px}.add-form button{padding:10px;font-size:10px}.add-form button span{display:none}.filters{padding:11px 18px}.task-list{padding:0 18px}.task-list small{display:none}.card-footer{padding:14px 18px}.card-footer>span:last-child{display:none}.page-footer{font-size:8px}.empty p{max-width:230px;margin:auto}}
`;
