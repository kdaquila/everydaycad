"""One CAD engine for many tests of the server, as each new one takes seconds to load.

A test only gets one that is idle. If its job crashed, got stuck or was given up, the
process ends, as it does in the app, and the next one is new. That one loads while the
tests before it run.
"""

import multiprocessing
from collections.abc import Callable
from typing import Any

from everydaycad import worker
from everydaycad.worker import Drop, Loaded

spawn = multiprocessing.get_context("spawn")


class Engine:
    """Both the process and the server's end of its pipe, as `Worker` uses them."""

    def __init__(self, load: Callable[[], None]) -> None:
        self._ours, self.theirs = spawn.Pipe()
        self._process = spawn.Process(
            target=worker.work, args=(self.theirs, load), daemon=True
        )
        self._open_jobs = 1  # to load
        self._has_news = False  # that it is loaded, for the next server

    @property
    def pid(self) -> int | None:
        return self._process.pid

    def start(self) -> None:
        if not self.pid:
            self._process.start()

    def kill(self) -> None:
        if self._open_jobs or not self._process.is_alive():
            self._process.kill()
            return
        self._has_news = True
        idle.append(self)

    def send(self, job: object, /) -> None:
        self._open_jobs += not isinstance(job, Drop)
        self._ours.send(job)

    def poll(self, timeout: float, /) -> bool:
        return self._has_news or self._ours.poll(timeout)

    def recv(self) -> Any:
        if self._has_news:
            self._has_news = False
            return Loaded()
        reply = self._ours.recv()
        self._open_jobs -= 1
        return reply


idle: list[Engine] = []


class Context:
    """What `Worker` starts its engine with, in place of `multiprocessing`'s."""

    def __init__(self, load: Callable[[], None]) -> None:
        self._load = load
        self._engine: Engine | None = None

    def Pipe(self) -> tuple[Engine, Any]:
        self._engine = idle.pop() if idle else Engine(self._load)
        if not idle:
            spare = Engine(self._load)
            spare.start()
            idle.append(spare)
        return self._engine, self._engine.theirs

    def Process(self, **_: object) -> Engine:
        assert self._engine
        return self._engine
