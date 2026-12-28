"""Keeps a process that does what can crash or never finish.

Open CASCADE does both on some shapes, and nothing in Python can stop that. In a process
of its own it only takes that along. `blending.py` and `reading.py` are such processes:
they are started as plain files, and each job is one line of JSON and some bytes, and so
is each reply.
"""

import atexit
import json
import os
import subprocess
import sys
from contextlib import suppress
from pathlib import Path
from threading import Lock, Timer
from time import monotonic
from typing import IO, Any

STARTING = 60  # seconds


class TookTooLong(Exception):
    pass


class Helper:
    """A process that calls Open CASCADE. It is started again when it crashes."""

    def __init__(self, script: str, does: str) -> None:
        """`script` is a file beside this one, and `does` what it is for, in words."""
        self._script = Path(__file__).with_name(script)
        self._does = does
        self._process: subprocess.Popen[bytes] | None = None
        self._is_ready = False
        self._lock = Lock()
        atexit.register(self.stop)
        if hasattr(os, "register_at_fork"):
            os.register_at_fork(after_in_child=self.forget)

    def prepare(self) -> None:
        """Start it already, without waiting for it."""
        with self._lock:
            if not self._process:
                self._process = self._start()

    def ask(self, job: dict[str, Any], data: bytes) -> tuple[dict[str, Any], bytes]:
        """Raises `EOFError` if it crashed, or `TookTooLong`."""
        with self._lock:
            if self._process and self._process.poll() is not None:
                self.stop()  # It died while there was nothing to do.
            process = self._wait_for_start()
            started = monotonic()
            try:
                assert process.stdin and process.stdout
                line = json.dumps({**job, "size": len(data)}).encode()
                process.stdin.write(line + b"\n" + data)
                process.stdin.flush()
                return _receive(process.stdout)
            except BaseException as error:  # Even Ctrl+C, as its reply may still come.
                self.stop()
                if not isinstance(error, OSError | EOFError):
                    raise
                if monotonic() - started >= job["seconds"]:
                    raise TookTooLong from error
                raise EOFError from error

    def _start(self) -> subprocess.Popen[bytes]:
        self._is_ready = False
        # With -P, the files beside it can't be taken for libraries of the same name.
        # In a session of its own, Ctrl+C in the terminal doesn't reach it.
        return subprocess.Popen(
            [sys.executable, "-P", str(self._script)],
            start_new_session=True,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )

    def _wait_for_start(self) -> subprocess.Popen[bytes]:
        process = self._process = self._process or self._start()
        if self._is_ready:
            return process
        assert process.stdout
        limit = Timer(STARTING, process.kill)
        limit.start()
        try:
            _receive(process.stdout)
        except EOFError as error:
            self.stop()
            message = f"the part of EverydayCAD that {self._does} doesn't start"
            raise RuntimeError(message) from error
        finally:
            limit.cancel()
        self._is_ready = True
        return process

    def stop(self) -> None:
        process, self._process = self._process, None
        if process:
            process.kill()
            for stream in (process.stdin, process.stdout):
                with suppress(OSError):
                    if stream:
                        stream.close()
            process.wait()

    def forget(self) -> None:
        """In a copy of this process, which can't share the other one."""
        self._process = None
        self._lock = Lock()


def _receive(stream: IO[bytes]) -> tuple[dict[str, Any], bytes]:
    line = stream.readline()
    if not line.endswith(b"\n"):
        raise EOFError
    header = json.loads(line)
    data = stream.read(header["size"])
    if len(data) < header["size"]:
        raise EOFError
    return header, data
