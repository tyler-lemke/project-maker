#!/usr/bin/env python3
"""A real pseudo-terminal for the terminal acceptance runner, using only the
Python standard library (pty, termios). It forks the command onto a PTY and
speaks JSON lines on stdin/stdout:

  in : {"t":"w","d":<base64>}                       bytes typed into the terminal
       {"t":"r","cols":n,"rows":n}                  resize (the child gets SIGWINCH)
       {"t":"s","sig":"SIGTERM"}                    signal the child process only
       {"t":"q"}                                    report the terminal's input modes
  out: {"t":"pid","pid":n}
       {"t":"d","d":<base64>}                       bytes the child wrote
       {"t":"x","code":n|null,"sig":"SIGxxx"|null}  the child exited
       {"t":"m","icanon":b,"echo":b,"isig":b}       reply to "q" (final:true once, after exit)

Usage: pty-bridge.py COLS ROWS CWD -- COMMAND [ARG...]   (environment is inherited)
"""
import base64, fcntl, json, os, pty, select, signal, struct, sys, termios

cols, rows, cwd = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3]
command = sys.argv[5:]
pid, master = pty.fork()
if pid == 0:
    os.chdir(cwd)
    os.execvpe(command[0], command, os.environ)
def size(c, r):
    fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))
size(cols, rows)
out = sys.stdout
def emit(obj):
    out.write(json.dumps(obj) + "\n"); out.flush()
emit({"t": "pid", "pid": pid})
buf = b""
status = None
stdin_open = True
while True:
    fds = [master] + ([0] if stdin_open else [])
    ready, _, _ = select.select(fds, [], [], 0.05)
    if master in ready:
        try:
            data = os.read(master, 65536)
        except OSError:
            data = b""
        if data:
            emit({"t": "d", "d": base64.b64encode(data).decode()})
        else:
            break
    if stdin_open and 0 in ready:
        chunk = os.read(0, 65536)
        if not chunk:
            stdin_open = False
        buf += chunk
        while b"\n" in buf:
            line, buf = buf.split(b"\n", 1)
            if not line.strip():
                continue
            cmd = json.loads(line)
            if cmd["t"] == "w":
                try: os.write(master, base64.b64decode(cmd["d"]))
                except OSError: pass
            elif cmd["t"] == "r":
                size(int(cmd["cols"]), int(cmd["rows"]))
            elif cmd["t"] == "s":
                try: os.kill(pid, getattr(signal, cmd["sig"]))
                except ProcessLookupError: pass
            elif cmd["t"] == "q":
                try:
                    lflag = termios.tcgetattr(master)[3]
                    emit({"t": "m", "icanon": bool(lflag & termios.ICANON), "echo": bool(lflag & termios.ECHO), "isig": bool(lflag & termios.ISIG)})
                except termios.error as error:
                    emit({"t": "m", "error": str(error)})
    if status is None:
        done, st = os.waitpid(pid, os.WNOHANG)
        if done:
            status = st
            # Drain what is left, then report.
            try:
                while select.select([master], [], [], 0.1)[0]:
                    data = os.read(master, 65536)
                    if not data: break
                    emit({"t": "d", "d": base64.b64encode(data).decode()})
            except OSError:
                pass
            break
if status is None:
    _, status = os.waitpid(pid, 0)
try:
    lflag = termios.tcgetattr(master)[3]
    emit({"t": "m", "final": True, "icanon": bool(lflag & termios.ICANON), "echo": bool(lflag & termios.ECHO), "isig": bool(lflag & termios.ISIG)})
except termios.error as error:
    emit({"t": "m", "final": True, "error": str(error)})
code = os.waitstatus_to_exitcode(status)
emit({"t": "x", "code": code if code >= 0 else None, "sig": signal.Signals(-code).name if code < 0 else None})
