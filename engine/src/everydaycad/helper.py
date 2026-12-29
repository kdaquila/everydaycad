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
from threading import Event, Lock, Thread, Timer
from time import monotonic
from typing import IO, Any

from everydaycad.worked import Other

STARTING = 60  # seconds
BUSY = 6
"""How many times longer a job can take by the clock than it may work, as a computer can
be busy with other things. What waits forever is stopped then too."""


class TookTooLong(Exception):
    def __init__(self, *, was_busy: bool = False) -> None:
        super().__init__()
        self.was_busy = was_busy
        """Whether it hardly got to work, so that nothing may be wrong with the job."""


class _Limit:
    """Stops a process that works for too long. Nothing in that process can, as Open
    CASCADE doesn't let anything else run there."""

    def __init__(
        self, process: subprocess.Popen[bytes], other: Other, seconds: float
    ) -> None:
        self._process = process
        self._other = other
        self._seconds = seconds
        self._before = other.worked()
        self._is_done = Event()
        self.ran_out: TookTooLong | None = None
        self._thread = Thread(target=self._watch, daemon=True)
        self._thread.start()

    def worked(self) -> float:
        return self._other.worked() - self._before

    def _watch(self) -> None:
        end = monotonic() + self._seconds * BUSY
        # It can't have worked for longer than it is there.
        left = self._seconds
        while not self._is_done.wait(max(0.0, min(left, end - monotonic()))):
            left = max(self._seconds - self.worked(), 0.0)
            if left and monotonic() < end:
                left = max(left, 0.02)
                continue
            self.ran_out = TookTooLong(was_busy=left > 0)
            self._process.kill()
            return

    def lift(self) -> None:
        self._is_done.set()
        self._thread.join()


class Helper:
    """A process that calls Open CASCADE. It is started again when it crashes."""

    def __init__(self, script: str, does: str) -> None:
        """`script` is a file beside this one, and `does` what it is for, in words."""
        self._script = Path(__file__).parent / script
        self._does = does
        self._process: subprocess.Popen[bytes] | None = None
        self._other: Other | None = None  # the same one, as soon as it is ready
        self.worked = 0.0
        """For how many seconds it did, in all jobs."""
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
        """`seconds` in the job is how long it may work. Raises `EOFError` if it
        crashed, or `TookTooLong`."""
        with self._lock:
            if self._process and self._process.poll() is not None:
                self.stop()  # It died while there was nothing to do.
            process, other = self._wait_for_start()
            seconds: float = job["seconds"]
            # If this process is gone by then, it stops by itself.
            by_itself = seconds * BUSY + 5
            other.end_after(seconds + 5)
            limit = _Limit(process, other, seconds)
            try:
                assert process.stdin and process.stdout
                about = {**job, "size": len(data), "seconds": by_itself}
                process.stdin.write(json.dumps(about).encode() + b"\n" + data)
                process.stdin.flush()
                reply = _receive(process.stdout)
            except BaseException as error:  # Even Ctrl+C, as its reply may still come.
                self._count(limit)
                self.stop()
                if not isinstance(error, OSError | EOFError):
                    raise
                raise limit.ran_out or EOFError from error
            self._count(limit)
            if limit.ran_out:  # Just too late, so there is a reply and no process.
                self.stop()
            return reply

    def _count(self, limit: _Limit) -> None:
        limit.lift()
        self.worked += limit.worked()

    def _start(self) -> subprocess.Popen[bytes]:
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

    def _wait_for_start(self) -> tuple[subprocess.Popen[bytes], Other]:
        process = self._process = self._process or self._start()
        if self._other:
            return process, self._other
        assert process.stdout
        limit = Timer(STARTING, process.kill)
        limit.start()
        try:
            ready, _ = _receive(process.stdout)
        except EOFError as error:
            self.stop()
            message = f"the part of EverydayCAD that {self._does} doesn't start"
            raise RuntimeError(message) from error
        finally:
            limit.cancel()
        # On Windows, `process` can be one that only started the real one.
        self._other = Other(ready["pid"])
        return process, self._other

    def stop(self) -> None:
        process, self._process = self._process, None
        other, self._other = self._other, None
        if other:
            other.close()
        if process:
            process.kill()
            for stream in (process.stdin, process.stdout):
                with suppress(OSError):
                    if stream:
                        stream.close()
            process.wait()

    def forget(self) -> None:
        """In a copy of this process, which can't share the other one."""
        self._process = self._other = None
        self._lock = Lock()


class Budget:
    """Some seconds of work for several jobs, or many times that by the clock."""

    def __init__(self, helper: Helper, seconds: float) -> None:
        self._helper = helper
        self._most = helper.worked + seconds
        self._end = monotonic() + seconds * BUSY

    @property
    def is_spent(self) -> bool:
        return self._helper.worked >= self._most or monotonic() >= self._end


def _receive(stream: IO[bytes]) -> tuple[dict[str, Any], bytes]:
    line = stream.readline()
    if not line.endswith(b"\n"):
        raise EOFError
    header = json.loads(line)
    data = stream.read(header["size"])
    if len(data) < header["size"]:
        raise EOFError
    return header, data
