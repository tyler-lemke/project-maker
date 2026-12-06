import { PassThrough, Writable } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import { render } from "ink";
import { expect, it } from "vitest";
import { loadCatalog } from "../src/domain/catalog.js";
import { parseProfile, type Profile } from "../src/domain/profile.js";
import { Workbench } from "../src/ui/workbench.js";
import { analyzeIntent, parseRequirements } from "../src/domain/intent.js";

const catalog = await loadCatalog();
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
let lastWrite = Date.now();
/** Wait until output has been quiet briefly: event-driven, not a fixed sleep. */
const settle = async () => {
  const started = Date.now();
  await sleep(25);
  while (Date.now() - started < 5000 && Date.now() - lastWrite < 35)
    await sleep(10);
};
function terminal(columns: number) {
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
        lastWrite = Date.now();
        const text = stripVTControlCharacters(String(chunk));
        if (text.trim()) frame = text;
        done();
      },
    }),
    { columns, rows: 24, isTTY: true },
  );
  return { stdin, stdout, frame: () => frame };
}
it("previews advanced requirements through the same pure recommendation used by setup", async () => {
  const io = terminal(110);
  const initial = parseProfile({ app: "web" });
  const instance = render(
    <Workbench
      initial={initial}
      catalog={catalog}
      onDone={() => {}}
      recommendationFor={(profile) =>
        analyzeIntent(
          profile,
          catalog,
          parseRequirements({ rendering: "ssr" }),
          [],
        ).recommendation
      }
    />,
    {
      stdin: io.stdin as unknown as NodeJS.ReadStream,
      stdout: io.stdout as unknown as NodeJS.WriteStream,
      debug: true,
      patchConsole: false,
      exitOnCtrlC: false,
    },
  );
  try {
    await settle();
    expect(io.frame()).toContain("Next.js");
    expect(io.frame()).toContain("web-next");
    io.stdin.write("p");
    await settle();
    expect(io.frame()).toContain("READY TO CREATE");
    expect(io.frame()).toContain("Next.js");
  } finally {
    instance.unmount();
    instance.cleanup();
    io.stdin.destroy();
    io.stdout.destroy();
  }
});
it("real keyboard input edits sliders and requires the review screen before selection", async () => {
  const io = terminal(80);
  let selection: Profile | null | undefined;
  const instance = render(
    <Workbench
      initial={parseProfile({
        name: "a".repeat(64),
        dataGB: 1_000_000,
        users: 100_000_000,
        lifetimeMonths: 120,
        quality: 100,
        teamSize: 1000,
      })}
      catalog={catalog}
      onDone={(value) => {
        selection = value;
      }}
    />,
    {
      stdin: io.stdin as unknown as NodeJS.ReadStream,
      stdout: io.stdout as unknown as NodeJS.WriteStream,
      debug: true,
      patchConsole: false,
      exitOnCtrlC: false,
    },
  );
  const exited = instance.waitUntilExit();
  const press = async (key: string) => {
    io.stdin.write(key);
    // Wait until the interface has consumed the input, then for output to settle.
    for (let i = 0; i < 500 && io.stdin.readableLength > 0; i++) await sleep(2);
    await settle();
  };
  try {
    await settle();
    expect(io.frame()).toContain("YOUR STARTING POINT");
    expect(io.frame().trimEnd().split("\n").length).toBeLessThanOrEqual(24);
    await press("\u001b[B");
    await press("\u001b[H");
    await press("\u001b[A");
    await press("\u001b[A");
    await press("\u0015");
    await press("quickstart");
    await press("\t");
    await press("\u001b[C");
    await press("p");
    expect(io.frame()).toContain("READY TO CREATE");
    expect(io.frame().trimEnd().split("\n").length).toBeLessThanOrEqual(24);
    expect(selection).toBeUndefined();
    await press("\u001b");
    expect(io.frame()).toContain("YOUR PROJECT");
    await press("p");
    expect(io.frame()).toContain("READY TO CREATE");
    await press("\r");
    expect(selection).toMatchObject({
      name: "quickstart",
      app: "mobile",
      dataGB: 0,
    });
    await exited;
  } finally {
    instance.unmount();
    instance.cleanup();
    io.stdin.destroy();
    io.stdout.destroy();
  }
});
it("cancel completes without selecting a project at narrow widths", async () => {
  const io = terminal(60);
  let selection: Profile | null | undefined;
  const instance = render(
    <Workbench
      initial={parseProfile({})}
      catalog={catalog}
      onDone={(value) => {
        selection = value;
      }}
    />,
    {
      stdin: io.stdin as unknown as NodeJS.ReadStream,
      stdout: io.stdout as unknown as NodeJS.WriteStream,
      debug: true,
      patchConsole: false,
      exitOnCtrlC: false,
    },
  );
  const exited = instance.waitUntilExit();
  try {
    await settle();
    expect(io.frame().trimEnd().split("\n").length).toBeLessThanOrEqual(24);
    io.stdin.write("q");
    await exited;
    expect(selection).toBeNull();
  } finally {
    instance.unmount();
    instance.cleanup();
    io.stdin.destroy();
    io.stdout.destroy();
  }
});
