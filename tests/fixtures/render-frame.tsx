// Renders one workbench frame with real ANSI output, for color-mode tests.
// Usage: FORCE_COLOR=3 [NO_COLOR=1] node --import tsx render-frame.tsx
import { PassThrough, Writable } from "node:stream";
import { render } from "ink";
import { createDraft } from "../../src/application/intent.js";
import { loadCatalog } from "../../src/domain/catalog.js";
import { WorkbenchApp } from "../../src/ui/app.js";

const stdin = Object.assign(new PassThrough(), {
  isTTY: true,
  setRawMode: () => stdin,
  ref: () => stdin,
  unref: () => stdin,
});
let frame = "";
const stdout = Object.assign(
  new Writable({
    write(chunk, _encoding, done) {
      if (String(chunk).trim()) frame = String(chunk);
      done();
    },
  }),
  { columns: 100, rows: 30, isTTY: true, hasColors: () => true },
);
const instance = render(
  <WorkbenchApp
    draft={createDraft({ catalog: await loadCatalog() })}
    onDone={() => {}}
  />,
  {
    stdin: stdin as unknown as NodeJS.ReadStream,
    stdout: stdout as unknown as NodeJS.WriteStream,
    debug: true,
    patchConsole: false,
    exitOnCtrlC: false,
  },
);
await new Promise((done) => setTimeout(done, 150));
process.stdout.write(JSON.stringify(frame));
instance.unmount();
instance.cleanup();
process.exit(0);
