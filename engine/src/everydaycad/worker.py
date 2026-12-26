"""Builds files in a process of its own, so that saving and typing never wait for it.

A thread wouldn't do, because Open CASCADE holds Python up until it is done.

`Worker` is the server's end, and `work` is what runs in the other process. They send
each other the classes below. Only the newest contents of a file are worth building, so
older ones are dropped, even halfway.
"""

import asyncio
import logging
import multiprocessing
import signal
from collections.abc import Callable, Iterable, Sequence
from contextlib import suppress
from dataclasses import dataclass
from threading import Condition, Thread
from typing import TYPE_CHECKING, Any, Protocol

from everydaycad import message_types as mt
from everydaycad.format import Problem, parse
from everydaycad.message_types import Measure, Measured, Shapes

if TYPE_CHECKING:
    from everydaycad.drawing import Drawing

KEPT = 4  # files whose solids stay ready for measuring

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class Build:
    name: str
    revision: str
    data: bytes


@dataclass(frozen=True)
class Built:
    name: str
    revision: str
    message: bytes


@dataclass(frozen=True)
class Question:
    asker: int
    measure: Measure


@dataclass(frozen=True)
class Answer:
    asker: int
    measured: Measured


@dataclass(frozen=True)
class Loaded:
    """The CAD libraries are ready, or why they aren't."""

    error: str | None = None


type Job = Build | Question
type News = Built | Answer | Loaded


class Pipe(Protocol):
    """One end of a connection. Its real type depends on the operating system."""

    def send(self, obj: Any, /) -> None: ...
    def recv(self) -> Any: ...


class Worker:
    """Keeps the other process running, and passes messages to and from it."""

    def __init__(self, load: Callable[[], None], hear: Callable[[News], None]) -> None:
        self._load = load
        self._hear = hear
        self._builds: dict[str, Build] = {}
        self._questions: list[Question] = []
        self._under_way: dict[str, Build] = {}
        self._wake = asyncio.Event()

    def give(self, job: Job) -> None:
        """This never waits. A newer build of the same file replaces an older one."""
        if isinstance(job, Question):
            self._questions.append(job)
        elif self._is_under_way(job):
            self._builds.pop(job.name, None)
        else:
            self._builds[job.name] = job
        self._wake.set()

    def _is_under_way(self, build: Build | Built) -> bool:
        now = self._under_way.get(build.name)
        return now is not None and now.revision == build.revision

    async def run(self) -> None:
        """Until cancelled, or until the CAD libraries turn out not to load."""
        while await self._run_once():
            log.error("The CAD engine stopped. Starting it again.")
            for build in self._under_way.values():
                self._hear(Built(build.name, build.revision, _crashed(build)))
            self._under_way = {}

    async def _run_once(self) -> bool:
        """Whether it got as far as loading, so that trying again makes sense."""
        context = multiprocessing.get_context("spawn")
        ours, theirs = context.Pipe()
        process = context.Process(target=work, args=(theirs, self._load), daemon=True)
        try:
            await asyncio.to_thread(process.start)
            theirs.close()  # Or its end would never seem to close.
            loaded = await self._receive(ours)
            self._hear(loaded or Loaded("It stopped while loading."))
            if not isinstance(loaded, Loaded) or loaded.error:
                return False
            sending = asyncio.create_task(self._send(ours))
            try:
                while news := await self._receive(ours):
                    if isinstance(news, Built) and self._is_under_way(news):
                        del self._under_way[news.name]
                    self._hear(news)
            finally:
                sending.cancel()
            return True
        finally:
            if process.pid:
                process.kill()

    async def _receive(self, pipe: Pipe) -> News | None:
        with suppress(EOFError, OSError):
            return await asyncio.to_thread(pipe.recv)
        return None

    async def _send(self, pipe: Pipe) -> None:
        with suppress(OSError):
            while True:
                await self._wake.wait()
                self._wake.clear()
                while self._questions or self._builds:
                    if self._questions:
                        job = self._questions.pop(0)
                    else:
                        job = self._builds.pop(next(iter(self._builds)))
                        self._under_way[job.name] = job
                    await asyncio.to_thread(pipe.send, job)


def _crashed(build: Build) -> bytes:
    message = "Building this file crashed the CAD engine. Undo the last change."
    return pack(build, [], [Problem("", message)])


def pack(
    build: Build, drawings: Sequence["Drawing"], problems: Iterable[Problem]
) -> bytes:
    """The binary `Shapes` message. The schema says how it is laid out."""
    shapes = Shapes(
        kind="shapes",
        name=build.name,
        revision=build.revision,
        parts=[drawing.part for drawing in drawings],
        problems=[mt.Problem(where=p.where, message=p.message) for p in problems],
    )
    text = shapes.model_dump_json(exclude_none=True).encode()
    text += b" " * (-len(text) % 4)
    numbers = (drawing.numbers for drawing in drawings)
    return b"".join([len(text).to_bytes(4, "little"), text, *numbers])


# In the other process


def work(pipe: Pipe, load: Callable[[], None]) -> None:
    signal.signal(signal.SIGINT, signal.SIG_IGN)  # The server stops this process.
    with suppress(OSError):  # The server is gone.
        error = None
        try:
            load()
        except Exception as failure:
            log.exception("The CAD libraries didn't load.")
            error = str(failure)
        pipe.send(Loaded(error))
        if not error:
            _Desk(pipe).work()


class _Desk:
    """Takes the jobs one by one, questions first."""

    def __init__(self, pipe: Pipe) -> None:
        self._pipe = pipe
        self._changed = Condition()
        self._closed = False
        self._builds: dict[str, Build] = {}
        self._questions: list[Question] = []
        self._ready: dict[str, tuple[str, dict[str, Drawing]]] = {}

    def work(self) -> None:
        # Another thread, so that newer jobs are seen while one is under way.
        Thread(target=self._listen, daemon=True).start()
        while job := self._next():
            if isinstance(job, Build):
                self._build(job)
            else:
                self._pipe.send(Answer(job.asker, self._measure(job.measure)))

    def _listen(self) -> None:
        with suppress(EOFError, OSError):
            while True:
                job: Job = self._pipe.recv()
                with self._changed:
                    if isinstance(job, Build):
                        self._builds[job.name] = job
                    else:
                        self._questions.append(job)
                    self._changed.notify()
        with self._changed:
            self._closed = True  # The server is gone, however it ended.
            self._changed.notify()

    def _next(self) -> Job | None:
        with self._changed:
            self._changed.wait_for(
                lambda: self._closed or self._questions or self._builds
            )
            if self._closed:
                return None
            if self._questions:
                return self._questions.pop(0)
            return self._builds.pop(next(iter(self._builds)))

    def _build(self, build: Build) -> None:
        from everydaycad.drawing import draw
        from everydaycad.rebuild import Outdated, rebuild

        def is_outdated() -> bool:
            return self._closed or build.name in self._builds

        drawings: dict[str, Drawing] = {}
        problems: list[Problem] = []
        try:
            built = rebuild(parse(build.data)[0], is_outdated)
            problems += built.problems
            for id, solid in built.parts.items():
                if is_outdated():
                    return
                try:
                    drawings[id] = draw(id, solid)
                except Exception as error:  # The other parts can still be shown.
                    log.exception("Something went wrong while drawing a part.")
                    message = f"This part can't be drawn: {error}"
                    problems.append(Problem(f"parts/{id}", message))
        except Outdated:
            return
        except Exception as error:
            log.exception("Something went wrong while building a file.")
            problems.append(Problem("", f"This file can't be built: {error}"))
        self._ready.pop(build.name, None)
        self._ready[build.name] = build.revision, drawings
        if len(self._ready) > KEPT:
            del self._ready[next(iter(self._ready))]
        message = pack(build, list(drawings.values()), problems)
        self._pipe.send(Built(build.name, build.revision, message))

    def _measure(self, question: Measure) -> Measured:
        from everydaycad.measure import angle, distance

        measured = Measured(kind="measured", reply_to=question.id)
        ready = self._ready.get(question.name)
        if ready is None or ready[0] != question.revision:
            return measured
        drawings = ready[1]
        try:
            a, b = (drawings[item.part].find(item) for item in question.items)
            measured.distance = distance(a, b)
            measured.angle = angle(a, b)
        except Exception:
            log.exception("Something went wrong while measuring.")
        return measured
