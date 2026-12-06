# Real-terminal acceptance

`npm run verify:terminal` builds the CLI, then drives the **built**
`dist/cli/main.js` on a real pseudo-terminal with keys, resizes and signals,
and writes `docs/terminal-validation-results.json`. Nothing here is a runtime
dependency of Project Maker or of a generated project.

```sh
npm run verify:terminal                          # all scenarios
npm run verify:terminal -- --only cancel-signals-descendants --verbose
npm run verify:terminal -- --backend posix-pty   # or node-pty
```

## What it records

Each scenario ends `passed`, `failed` or `unavailable` (with the reason), plus
the observations and the actions it took. A scenario that needs something this
host does not have (a reachable registry, a PTY backend) is `unavailable`; it
is never reported as passed. The results file also lists a cell per platform:
only the host that actually ran has a result, every other platform is
`unavailable` until someone runs the same command there. Mocked or compiled-only
Windows branches establish nothing.

## PTY backends

- `node-pty` — the preferred backend. It lives in this separate, development-only
  workspace so no native addon reaches the package or generated starters. Install
  it with an exact version and commit the resulting `package-lock.json`:

  ```sh
  cd scripts/terminal-tests
  npm install --save-exact node-pty@<chosen version>
  ```

  Record the version and integrity you chose and the platforms where its native
  build and load succeeded. A build or load failure is `unavailable`, not a pass.

- `posix-pty` — a standard-library bridge (`pty-bridge.py`, Python 3 `pty` and
  `termios`) used when node-pty cannot be loaded. It is a real PTY on macOS and
  Linux and can also read the terminal's input modes after the child exits. It
  does not exist on Windows (ConPTY needs node-pty).

The results file names the backend that ran each scenario.

## The screen model

`lib/screen.ts` is a small VT model (cursor movement, erase line/screen, column
moves; styling ignored). It is an oracle for layout and text, not a full
terminal emulator, and a scenario that depends on anything else must not use it.

## Environment

Every session gets an owned temporary home, output and cache and an allowlisted
environment (`PATH`, `HOME`, `TERM`, `LANG` and what the scenario adds). Nothing
inherited from the caller (tokens, registries, credentials) reaches the child.
