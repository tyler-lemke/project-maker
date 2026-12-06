import { spawn } from "node:child_process";
const production = process.argv.includes("production");
const entries = production ? ["dist/server/main.js"] : ["--import tsx server/main.ts"];
const children = [];
let stopping = false;
let timer;
function stop(code = 0) {
  if (stopping) return; stopping = true; process.exitCode = code;
  for (const child of children) child.kill("SIGTERM");
  timer = setTimeout(() => { for (const child of children) if (child.exitCode === null) child.kill("SIGKILL"); }, 5000);
  timer.unref();
}
function launch(args, port) {
  const child = spawn(process.execPath, args, { stdio: "inherit", env: { ...process.env, ...(port ? { PORT: String(port) } : {}) } });
  children.push(child);
  child.on("error", (error) => { console.error(error.message); stop(1); });
  child.on("exit", (code) => { if (!stopping) stop(code || 1); if (children.every((item) => item.exitCode !== null || item.signalCode !== null)) clearTimeout(timer); });
}
for (const entry of entries) launch(production ? [entry] : entry.split(" "), Number(process.env.PORT ?? 3001));
if (!production) launch(["node_modules/vite/bin/vite.js"]);
process.once("SIGINT", () => stop(0)); process.once("SIGTERM", () => stop(0));
