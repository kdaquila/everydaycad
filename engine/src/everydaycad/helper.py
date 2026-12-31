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
from collections.abc import Callable
from contextlib import suppress
from pathlib import Path
from threading import Event, Lock, Thread, Timer
from time import monotonic
from typing import IO, Any, override

from everydaycad.worked import Other

STARTING = 60  # seconds
LOOK_EVERY = 0.1
GRACE = 0.5
"""Seconds that a job may still take once nobody wants it any more. Stopping the process
costs about as much, as it has to load Open CASCADE again."""
BUSY = 6
"""How many times longer a job can take by the clock than it may work, as a computer can
be busy with other things. What waits forever is stopped then too."""


class TookTooLong(Exception):
    def __init__(self, *, was_busy: bool = False) -> None:
        super().__init__()
        self.was_busy = was_busy
        """Whether it hardly got to work, so that nothing may be wrong with the job."""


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
        self._talk: _Talk | None = None  # the last one
        self._lock = Lock()
        atexit.register(self.stop)
        if hasattr(os, "register_at_fork"):
            os.register_at_fork(after_in_child=self.forget)

    def prepare(self) -> None:
        """Start it already, without waiting for it."""
        with self._lock:
            if not self._process:
                self._process = self._start()

    def ask(
        self,
        job: dict[str, Any],
        data: bytes,
        keep_going: Callable[[], None] = lambda: None,
    ) -> tuple[dict[str, Any], bytes]:
        """`seconds` in the job is how long it may work. Raises `EOFError` if it
        crashed, or `TookTooLong`. `keep_going` is called along the way. What it raises
        is raised here, once the job is over or was stopped after `GRACE`."""
        with self._lock:
            if self._process and self._process.poll() is not None:
                self.stop()  # It died while there was nothing to do.
            process, other = self._wait_for_start()
            seconds: float = job["seconds"]
            # If this process is gone by then, it stops by itself.
            by_itself = seconds * BUSY + 5
            other.end_after(seconds + 5)
            about = {**job, "size": len(data), "seconds": by_itself}
            sent = json.dumps(about).encode() + b"\n" + data
            talk = self._talk = _Talk(process, sent)
            before = other.worked()
            try:
                try:
                    unwanted = self._wait(talk, other, seconds, keep_going)
                finally:
                    self.worked += other.worked() - before
                if not talk.reply:
                    raise EOFError
            except BaseException:  # Even Ctrl+C, as its reply may still come.
                self.stop()
                raise
            if unwanted:
                raise unwanted
            return talk.reply

    def _wait(
        self,
        talk: "_Talk",
        other: Other,
        seconds: float,
        keep_going: Callable[[], None],
    ) -> Exception | None:
        """What `keep_going` raised, if the job was over soon after that.

        Nothing in the other process can stop it, as Open CASCADE doesn't let
        anything else run there. This one looks often, as Windows only hears Ctrl+C in
        between."""
        before = other.worked()
        end = monotonic() + seconds * BUSY
        unwanted: Exception | None = None
        since = 0.0
        while not talk.is_over.wait(min(LOOK_EVERY, seconds)):
            if other.worked() - before >= seconds:
                raise TookTooLong
            if monotonic() >= end:
                raise TookTooLong(was_busy=True)
            if not unwanted:
                try:
                    keep_going()
                except Exception as error:
                    unwanted, since = error, monotonic()
            elif monotonic() - since >= GRACE:
                raise unwanted
        return unwanted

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
            if self._talk:
                self._talk.join()  # It ends with the process.
            for stream in (process.stdin, process.stdout):
                with suppress(OSError):
                    if stream:
                        stream.close()
            process.wait()

    def forget(self) -> None:
        """In a copy of this process, which can't share the other one."""
        self._process = self._other = self._talk = None
        self._lock = Lock()


class _Talk(Thread):
    """Sends a job, and waits for the reply."""

    def __init__(self, process: subprocess.Popen[bytes], sent: bytes) -> None:
        super().__init__(daemon=True)
        self._process = process
        self._sent = sent
        self.reply: tuple[dict[str, Any], bytes] | None = None
        """Nothing if the other process is gone."""
        self.is_over = Event()
        self.start()

    @override
    def run(self) -> None:
        try:
            assert self._process.stdin and self._process.stdout
            self._process.stdin.write(self._sent)
            self._process.stdin.flush()
            self.reply = _receive(self._process.stdout)
        except (OSError, EOFError):
            pass
        finally:
            self.is_over.set()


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
