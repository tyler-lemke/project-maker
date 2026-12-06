import { useEffect, useState } from "react";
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
    <aside className="sidebar"><a className="brand" href="/" aria-label="Home"><span className="brand-mark">◈</span>Launchpad</a><div className="nav-label">YOUR SPACE</div><div className="nav-item active"><span>▦</span> Workspace <span className="nav-dot" /></div><div className="sidebar-bottom"><span className="avatar">L</span><div>Your next chapter<small>One good idea at a time</small></div></div></aside>
    <main><header className="topbar"><span>Workspace <span className="crumb">/ Overview</span></span><span className="status-pill"><i /> Ready to build</span></header>
      <div className="content"><div className="eyebrow">A LITTLE STRUCTURE. A LOT OF POSSIBILITY.</div><div className="heading-row"><div><h1>Good things start here<span>.</span></h1><p>A clear space to capture your next move and make it happen.</p></div><span className="date-label">YOUR WORKSPACE</span></div>
      <section className="stats" aria-label="Progress"><article><span>In your workspace</span><strong>{tasks.length.toString().padStart(2,"0")}</strong><small>Ideas with somewhere to go</small></article><article><span>Moving forward</span><strong>{(tasks.length-complete).toString().padStart(2,"0")}</strong><small>One step closer to done</small></article><article className="accent-stat"><span>Made it happen</span><strong>{complete.toString().padStart(2,"0")}<span>↗</span></strong><small>Small wins add up</small></article></section>
      <section className="workspace-card"><div className="card-top"><div><h2>Your next moves</h2><p>Less noise. More progress.</p></div><span className="card-badge">Saved to your workspace</span></div>
      <form onSubmit={submit} className="add-form"><label className="sr-only" htmlFor="task-title">New task</label><span aria-hidden="true">＋</span><input id="task-title" placeholder="What would you like to make happen?" value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} disabled={!ready || pending}/><button type="submit" disabled={!ready || pending || !title.trim()}>{pending ? "Saving…" : "Add a task"} <span aria-hidden="true">↗</span></button></form>
      {error && <div className="error" role="alert">{error} {!ready && <button type="button" onClick={() => window.location.reload()}>Retry loading</button>}</div>}
      <div className="filters" aria-label="Filter tasks">{(["all","active","done"] as const).map((value) => <button key={value} aria-pressed={filter===value} className={filter===value?"selected":""} onClick={() => setFilter(value)}>{value === "all" ? "All tasks" : value === "active" ? "In progress" : "Completed"}</button>)}<span>{visible.length} items</span></div>
      {!ready && !error ? <div className="empty" role="status">Opening your workspace…</div> : visible.length === 0 ? <div className="empty"><div className="empty-icon">◇</div><h3>A little room for possibility.</h3><p>{tasks.length ? "Nothing in this view. Try another filter." : "Add your first task. Your next chapter starts with a small step."}</p></div> : <ul className="task-list">{visible.map((task) => <li key={task.id} className={task.completed?"completed":""}><input aria-label={"Complete " + task.title} type="checkbox" checked={task.completed} disabled={pending} onChange={() => void run(() => completeTask(task.id,!task.completed))}/><span>{task.title}</span><small>{task.completed?"Done":"In progress"}</small><button aria-label={"Delete " + task.title} disabled={pending} onClick={() => void run(() => removeTask(task.id))}>×</button></li>)}</ul>}
      <div className="card-footer"><span><i /> Every small step counts.</span><span>Make something you care about.</span></div></section>
      <footer className="page-footer"><span>Launchpad · Your space to make progress.</span><span>Built for what's next <span className="star">✳</span></span></footer></div>
    </main></div>;
}
