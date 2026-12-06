import { createApp } from "./app.js";
import { listen } from "./host.js";
await listen(await createApp(), 3001);
