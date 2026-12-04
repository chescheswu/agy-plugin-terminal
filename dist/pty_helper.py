#!/usr/bin/python3
"""
Lightweight PTY bridge using Python 3 standard library only.
Protocol (JSONL over stdin/stdout):
  Parent -> Helper (first line):
    {"argv": ["/bin/zsh", "-l"], "cwd": "/Users/...", "cols": 100, "rows": 30, "env": {}}
  Parent -> Helper (subsequent lines):
    {"t": "i", "d": "<base64>"}
    {"t": "r", "cols": 120, "rows": 40}
    {"t": "k"}
  Helper -> Parent:
    {"t": "s", "pid": 12345}
    {"t": "o", "d": "<base64>"}
    {"t": "x", "code": 0, "signal": 0}
"""

import base64
import errno
import fcntl
import json
import os
import pty
import select
import signal
import struct
import sys
import termios
import time


def set_winsize(fd: int, rows: int, cols: int) -> None:
    rows = max(1, min(500, int(rows)))
    cols = max(1, min(1000, int(cols)))
    winsize = struct.pack("HHHH", rows, cols, 0, 0)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, winsize)


def build_env(extra_env: dict) -> dict:
    env = dict(os.environ)
    env["TERM"] = "xterm-256color"
    env["COLORTERM"] = "truecolor"
    env["LANG"] = env.get("LANG") or "en_US.UTF-8"
    env["LC_CTYPE"] = "UTF-8"
    env["SHELL"] = "/bin/zsh"

    preferred = [
        os.path.expanduser("~/.npm-global/bin"),
        "/opt/homebrew/bin",
        "/usr/local/bin",
    ]
    current_parts = [p for p in env.get("PATH", "").split(":") if p]
    merged = []
    seen = set()
    for p in preferred + current_parts:
        if p not in seen:
            seen.add(p)
            merged.append(p)
    env["PATH"] = ":".join(merged)

    if isinstance(extra_env, dict):
        for k, v in extra_env.items():
            if isinstance(k, str) and isinstance(v, str):
                env[k] = v
    return env


def emit(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def kill_process_group(pid: int) -> None:
    if pid <= 0:
        return
    for sig, wait_s in (
        (signal.SIGHUP, 0.15),
        (signal.SIGTERM, 0.25),
        (signal.SIGKILL, 0.05),
    ):
        try:
            os.killpg(pid, sig)
        except ProcessLookupError:
            return
        except OSError:
            pass
        deadline = time.monotonic() + wait_s
        while time.monotonic() < deadline:
            try:
                wpid, _ = os.waitpid(pid, os.WNOHANG)
                if wpid == pid:
                    return
            except ChildProcessError:
                return
            time.sleep(0.02)


def decode_wait_status(status: int) -> tuple[int, int]:
    if os.WIFEXITED(status):
        return os.WEXITSTATUS(status), 0
    if os.WIFSIGNALED(status):
        sig = os.WTERMSIG(status)
        return 128 + sig, sig
    return 1, 0


def main() -> int:
    if len(sys.argv) > 1 and sys.argv[1].strip():
        cfg = json.loads(sys.argv[1])
    else:
        first_line = sys.stdin.readline()
        if not first_line:
            return 1
        cfg = json.loads(first_line)

    argv = cfg.get("argv") or ["/bin/zsh", "-l"]
    cwd = cfg.get("cwd") or os.path.expanduser("~")
    cols = int(cfg.get("cols") or 100)
    rows = int(cfg.get("rows") or 30)
    env = build_env(cfg.get("env") or {})

    pid, master_fd = pty.fork()
    if pid == 0:
        # Child process (already in its own session/process group via pty.fork)
        try:
            os.chdir(cwd)
        except OSError:
            os.chdir(os.path.expanduser("~"))
        os.execvpe(argv[0], argv, env)
        os._exit(127)

    # Parent
    try:
        set_winsize(master_fd, rows, cols)
    except OSError:
        pass

    flags = fcntl.fcntl(master_fd, fcntl.F_GETFL)
    fcntl.fcntl(master_fd, fcntl.F_SETFL, flags | os.O_NONBLOCK)

    stdin_fd = sys.stdin.fileno()
    stdin_flags = fcntl.fcntl(stdin_fd, fcntl.F_GETFL)
    fcntl.fcntl(stdin_fd, fcntl.F_SETFL, stdin_flags | os.O_NONBLOCK)

    shutting_down = False

    def handle_term(_signum, _frame):
        nonlocal shutting_down
        shutting_down = True

    signal.signal(signal.SIGTERM, handle_term)
    signal.signal(signal.SIGINT, handle_term)

    emit({"t": "s", "pid": pid})

    stdin_buf = b""
    stdin_closed = False
    exit_code = None
    exit_sig = 0

    def process_stdin_line(raw_line: bytes) -> None:
        nonlocal shutting_down
        line = raw_line.decode("utf-8", errors="replace").strip()
        if not line:
            return
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            return
        t = msg.get("t")
        if t == "i":
            data = base64.b64decode(msg.get("d") or "")
            view = memoryview(data)
            written = 0
            while written < len(view):
                try:
                    n = os.write(master_fd, view[written:])
                    if n <= 0:
                        break
                    written += n
                except BlockingIOError:
                    time.sleep(0.005)
                except OSError:
                    break
        elif t == "r":
            try:
                set_winsize(master_fd, msg.get("rows", 30), msg.get("cols", 100))
                os.killpg(pid, signal.SIGWINCH)
            except OSError:
                pass
        elif t == "k":
            shutting_down = True
            kill_process_group(pid)

    def drain_master() -> bool:
        got_eof = False
        while True:
            try:
                chunk = os.read(master_fd, 65536)
                if not chunk:
                    got_eof = True
                    break
                emit({"t": "o", "d": base64.b64encode(chunk).decode("ascii")})
            except BlockingIOError:
                break
            except OSError as e:
                if e.errno in (errno.EIO, errno.EBADF):
                    got_eof = True
                    break
                break
        return got_eof

    while not shutting_down:
        read_fds = [master_fd]
        if not stdin_closed:
            read_fds.append(stdin_fd)
        try:
            rlist, _, _ = select.select(read_fds, [], [], 0.25)
        except InterruptedError:
            continue

        if master_fd in rlist:
            eof = drain_master()
            if eof:
                break

        if stdin_fd in rlist:
            try:
                chunk = os.read(stdin_fd, 65536)
                if not chunk:
                    stdin_closed = True
                    shutting_down = True
                    break
                stdin_buf += chunk
                while b"\n" in stdin_buf:
                    line, stdin_buf = stdin_buf.split(b"\n", 1)
                    process_stdin_line(line)
            except BlockingIOError:
                pass
            except OSError:
                stdin_closed = True
                shutting_down = True
                break

        if exit_code is None:
            try:
                wpid, status = os.waitpid(pid, os.WNOHANG)
                if wpid == pid:
                    exit_code, exit_sig = decode_wait_status(status)
                    drain_master()
                    break
            except ChildProcessError:
                exit_code, exit_sig = 0, 0
                break

    if shutting_down and exit_code is None:
        kill_process_group(pid)

    drain_master()

    if exit_code is None:
        try:
            wpid, status = os.waitpid(pid, os.WNOHANG)
            if wpid == pid:
                exit_code, exit_sig = decode_wait_status(status)
            else:
                exit_code, exit_sig = 0, 0
        except ChildProcessError:
            exit_code, exit_sig = 0, 0

    try:
        os.close(master_fd)
    except OSError:
        pass

    emit({"t": "x", "code": exit_code, "signal": exit_sig})
    return 0


if __name__ == "__main__":
    sys.exit(main())
