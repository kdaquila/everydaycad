"""Builds files in a process of its own, so that saving and typing never wait for it.

A thread wouldn't do, because Open CASCADE holds Python up until it is done.

`Worker` is the server's end, and `work` is what runs in the other process. It gets one
job at a time and always sends one reply, so if it stops, that job is the one to blame.
Work that nobody waits for any more is dropped, even halfway.
"""

import asyncio
import logging
import multiprocessing
import os
import signal
import time
from asyncio import FIRST_COMPLETED
from base64 import b64encode
from collections.abc import Callable, Iterable, Sequence
from contextlib import suppress
from dataclasses import dataclass
from queue import Queue
from threading import Thread
from typing import TYPE_CHECKING, Any, Protocol

from everydaycad import message_types as mt
from everydaycad.format import FormatError, Problem, parse
from everydaycad.message_types import Measure, Measured, Pictures, Previewed, Shapes

if TYPE_CHECKING:
    from everydaycad.drawing import Drawing
    from everydaycad.format_types import EcadFile, Part, PartPlace
    from everydaycad.memory import Memory
    from everydaycad.naming import NamedSolid
    from everydaycad.placing import Placing
    from everydaycad.rebuild import Rebuild

KEPT = 4  # builds whose solids stay ready for measuring
PICTURE_SIZE = (640, 480)
PATIENCE = 5  # seconds that other work waits for a job that doesn't end
EXPORT_PATIENCE = 60  # the same for an export, as a person asked for that and waits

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
    build: Build
    """What to measure, in case it isn't ready any more."""


@dataclass(frozen=True)
class Preview:
    """A version to look at before it is saved."""

    asker: int
    id: int
    build: Build


@dataclass(frozen=True)
class Export:
    """A file for other programs."""

    asker: int
    ask: mt.Export
    data: bytes


@dataclass(frozen=True)
class Look:
    """What to draw of one version."""

    title: str
    changes: tuple[str, ...]
    data: bytes


@dataclass(frozen=True)
class Draw:
    """Pictures of versions, to compare them."""

    asker: int
    id: int
    looks: tuple[Look, ...]


@dataclass(frozen=True)
class Drop:
    """The job under way isn't needed any more."""


@dataclass(frozen=True)
class Dropped:
    """The reply to a job that was dropped."""


@dataclass(frozen=True)
class Answer:
    asker: int
    reply: Measured | Pictures | Previewed | mt.NotExported | bytes


@dataclass(frozen=True)
class Loaded:
    """The CAD libraries are ready, or why they aren't."""

    error: str | None = None


type Job = Build | Question | Preview | Export | Draw
type News = Built | Answer | Loaded
type Reply = Built | Answer | Dropped

ORDER = (Question, Build, Export, Preview, Draw)


class Pipe(Protocol):
    """One end of a connection. Its real type depends on the operating system."""

    def send(self, obj: Any, /) -> None: ...
    def recv(self) -> Any: ...
    def poll(self, timeout: float, /) -> bool: ...


class Worker:
    """Keeps the other process running, and passes messages to and from it."""

    def __init__(
        self,
        load: Callable[[], None],
        hear: Callable[[News], None],
        is_wanted: Callable[[Job], bool],
    ) -> None:
        self._load = load
        self._hear = hear
        self._is_wanted = is_wanted
        self._waiting: list[tuple[float, Job]] = []  # with when each was given
        self._stopped: Build | None = None  # the last one that took too long
        self._wake = asyncio.Event()

    def give(self, job: Job) -> None:
        """This never waits."""
        self._waiting.append((time.monotonic(), job))
        self.look_again()

    def look_again(self) -> None:
        """What is wanted has changed."""
        self._wake.set()

    async def run(self) -> None:
        """Until cancelled, or until the CAD libraries turn out not to load."""
        while await self._run_once():
            log.error("The CAD engine stopped. Starting it again.")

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
            while await self._do(await self._next(), ours):
                pass
            return True
        finally:
            if process.pid:
                process.kill()

    async def _next(self) -> Job:
        """Questions first, as those are quick, and pictures last."""
        while True:
            self._forget_unwanted()
            if self._waiting:
                self._waiting.sort(key=lambda it: ORDER.index(type(it[1])))
                return self._waiting.pop(0)[1]
            self._wake.clear()
            await self._wake.wait()

    def _forget_unwanted(self) -> None:
        for _, job in self._waiting:
            if not isinstance(job, Build) and not self._is_wanted(job):
                self._hear(_no_answer(job))
        self._waiting = [it for it in self._waiting if self._is_wanted(it[1])]

    async def _do(self, job: Job, pipe: Pipe) -> bool:
        """Whether the process can go on after this job."""
        started = time.monotonic()
        with suppress(OSError):  # It stopped, which `receiving` finds out too.
            await asyncio.to_thread(pipe.send, job)
        receiving = asyncio.create_task(self._receive(pipe))
        dropped = False
        while not receiving.done():
            self._wake.clear()
            self._forget_unwanted()
            # A preview can wait, so nothing else is stopped for one.
            others = [it for it in self._waiting if not isinstance(it[1], Preview)]
            steps_aside = bool(others) and isinstance(job, Preview)
            if not dropped and (steps_aside or not self._is_wanted(job)):
                dropped = True
                with suppress(OSError):
                    await asyncio.to_thread(pipe.send, Drop())
            left = None  # A long job is left alone while nothing else waits.
            if others or (self._waiting and isinstance(job, Preview)):
                first = min(given for given, _ in others or self._waiting)
                is_awaited = isinstance(job, Export) and not dropped
                patience = EXPORT_PATIENCE if is_awaited else PATIENCE
                left = max(first, started) + patience - time.monotonic()
                if left <= 0:
                    self._give_up(job)
                    return False
            waking = asyncio.create_task(self._wake.wait())
            await asyncio.wait(
                {receiving, waking}, timeout=left, return_when=FIRST_COMPLETED
            )
            waking.cancel()

        reply: Reply | None = receiving.result()
        if isinstance(reply, Built | Answer):
            self._hear(reply)
        elif isinstance(job, Preview | Export) and reply is None:
            what = "Building" if isinstance(job, Preview) else "Exporting"
            self._hear(_no_answer(job, f"{what} this crashes the CAD engine."))
        elif isinstance(job, Preview) and self._is_wanted(job):
            self._waiting.append((time.monotonic(), job))  # It stepped aside.
        elif not isinstance(job, Build):
            self._hear(_no_answer(job))
        elif reply is None:
            self._hear(_failed(job, "crashed the CAD engine. Undo the last change."))
        return reply is not None

    def _give_up(self, job: Job) -> None:
        log.error("The CAD engine takes too long, and other work waits.")
        if not isinstance(job, Build):
            what = "Exporting" if isinstance(job, Export) else "Building"
            self._hear(_no_answer(job, f"{what} this takes too long."))
        elif job == self._stopped:
            self._hear(_failed(job, "took too long. Undo the last change."))
        elif self._is_wanted(job):  # It gets one more try, after the others.
            self._stopped = job
            self._waiting.append((time.monotonic(), job))

    async def _receive(self, pipe: Pipe) -> Any:
        # Not just `recv`, which can't be cancelled. On Windows it would wait forever if
        # the process was stopped before it took over its end, and the server with it.
        with suppress(EOFError, OSError):
            while not await asyncio.to_thread(pipe.poll, 0.2):
                pass
            return await asyncio.to_thread(pipe.recv)
        return None


def _no_answer(
    job: Question | Preview | Export | Draw, problem: str | None = None
) -> Answer:
    if isinstance(job, Export):
        return Answer(job.asker, not_exported(job.ask.id, problem or ""))
    if isinstance(job, Draw):
        return Answer(job.asker, without_pictures(job))
    if isinstance(job, Preview):
        reply = Previewed(kind="previewed", reply_to=job.id, problem=problem)
        return Answer(job.asker, reply)
    return Answer(job.asker, Measured(kind="measured", reply_to=job.measure.id))


def without_pictures(job: Draw) -> Pictures:
    sides = [
        mt.Side(title=look.title, changes=[*look.changes], problems=[])
        for look in job.looks
    ]
    return Pictures(kind="pictures", reply_to=job.id, sides=sides)


def not_exported(
    reply_to: int, about: str, problems: Iterable[Problem] = ()
) -> mt.NotExported:
    return mt.NotExported(
        kind="not_exported",
        reply_to=reply_to,
        about=about,
        problems=to_messages(problems),
    )


def _failed(build: Build, what: str) -> Built:
    problem = Problem("", f"Building this file {what}")
    return Built(build.name, build.revision, pack(build, [], [problem]))


def to_messages(problems: Iterable[Problem]) -> list[mt.Problem]:
    return [
        mt.Problem(
            where=problem.where,
            message=problem.message,
            choices=[
                mt.Thing(kind=it.kind, part=it.part, name=it.name)
                for it in problem.choices
            ]
            or None,
        )
        for problem in problems
    ]


def pack(
    build: Build,
    drawings: Sequence["Drawing"],
    problems: Iterable[Problem],
    sketches: Sequence[mt.SketchShape] = (),
    planes: Sequence[mt.PlaneShape] = (),
    notes: Sequence[mt.NotePlace] = (),
    axes: Sequence[mt.AxisShape] = (),
    points: Sequence[mt.PointShape] = (),
    ucs: Sequence[mt.PlaneShape] = (),
    placed: Sequence[mt.PlacedPart] = (),
    reply_to: int | None = None,
) -> bytes:
    """The binary `Shapes` message. The schema says how it is laid out."""
    shapes = Shapes(
        kind="shapes",
        name=build.name,
        reply_to=reply_to,
        revision=build.revision,
        parts=[drawing.part for drawing in drawings],
        sketches=list(sketches),
        planes=list(planes) or None,
        axes=list(axes) or None,
        points=list(points) or None,
        ucs=list(ucs) or None,
        notes=list(notes) or None,
        placed=list(placed) or None,
        problems=to_messages(problems),
    )
    return _binary(shapes, *(drawing.numbers for drawing in drawings))


def _placed(part: "Part", now: "Placing") -> mt.PlacedPart:
    def told(place: "PartPlace | None") -> mt.PartPlace | None:
        return mt.PartPlace.model_validate(place.model_dump()) if place else None

    return mt.PlacedPart(id=part.id, was=told(part.place), place=told(now.written()))


def with_name(built: Built, name: str) -> Built:
    """The same shapes, for a file that has another name now."""
    start = 4 + int.from_bytes(built.message[:4], "little")
    shapes = Shapes.model_validate_json(built.message[4:start])
    shapes.name = name
    return Built(name, built.revision, _binary(shapes, built.message[start:]))


def _binary(message: Shapes | mt.Exported, *data: bytes) -> bytes:
    text = message.model_dump_json(exclude_none=True).encode()
    text += b" " * (-len(text) % 4)
    return b"".join([len(text).to_bytes(4, "little"), text, *data])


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
            from everydaycad.blend import prepare

            prepare()  # Or the first fillet would wait for this.
            _Desk(pipe).work()


@dataclass(frozen=True)
class _Ready:
    """What is kept of a build, for measuring."""

    drawings: "dict[str, Drawing]"
    placings: "dict[str, Placing]"
    """Where each part is, seen from where it was drawn."""


class _Desk:
    """Does the jobs one by one."""

    def __init__(self, pipe: Pipe) -> None:
        self._pipe = pipe
        self._jobs = Queue[Job]()
        self._is_dropped = False
        self._ready: dict[Build, _Ready] = {}
        self._memory: Memory | None = None  # made once the CAD libraries are there

    def work(self) -> None:
        # Another thread, so that `Drop` is seen while a job is under way.
        Thread(target=self._listen, daemon=True).start()
        while True:
            self._pipe.send(self._do(self._jobs.get()))

    def _do(self, job: Job) -> Reply:
        from everydaycad.rebuild import Outdated

        try:
            if isinstance(job, Build):
                return self._build(job)
            if isinstance(job, Draw):
                return self._draw(job)
            if isinstance(job, Preview):
                built = self._build(job.build, job.id)
                return Answer(job.asker, built.message)
            if isinstance(job, Export):
                return self._export(job)
            if job.build not in self._ready:
                self._build(job.build)
            return self._measure(job)
        except Outdated:
            return Dropped()

    def _listen(self) -> None:
        with suppress(EOFError, OSError):
            while True:
                job: Job | Drop = self._pipe.recv()
                self._is_dropped = isinstance(job, Drop)
                if not isinstance(job, Drop):
                    self._jobs.put(job)
        # The server is gone, however it ended. A build may never notice by itself.
        os._exit(0)

    def _rebuild(self, data: bytes) -> "tuple[EcadFile, Rebuild]":
        from everydaycad.memory import Memory
        from everydaycad.rebuild import rebuild

        self._memory = self._memory or Memory()
        file, found = parse(data)
        built = rebuild(file, lambda: self._is_dropped, self._memory, found)
        return file, built

    def _drawn(self, id: str, solid: "NamedSolid") -> "Drawing | None":
        """The drawing that was made of this very solid, if it is still there."""
        for ready in self._ready.values():
            drawing = ready.drawings.get(id)
            if drawing and drawing.source is solid:
                return drawing
        return None

    def _build(self, build: Build, reply_to: int | None = None) -> Built:
        from everydaycad.assembling import assemblies
        from everydaycad.drawing import (
            draw,
            draw_axis,
            draw_plane,
            draw_point,
            draw_sketch,
        )
        from everydaycad.placing import Placing
        from everydaycad.rebuild import Outdated
        from everydaycad.spots import find_notes

        drawings: dict[str, Drawing] = {}
        placings: dict[str, Placing] = {}
        sketches: list[mt.SketchShape] = []
        planes: list[mt.PlaneShape] = []
        axes: list[mt.AxisShape] = []
        points: list[mt.PointShape] = []
        ucs: list[mt.PlaneShape] = []
        notes: list[mt.NotePlace] = []
        placed: list[mt.PlacedPart] = []
        problems: list[Problem] = []
        try:
            file, built = self._rebuild(build.data)
            problems += built.problems
            homes = file.documents
            placings = {it.id: Placing.of(it.place) for at in homes for it in at.parts}
            assembled = assemblies(file, built.joints, self._memory)
            for home in homes:
                assembly = assembled[home.id]
                problems += assembly.problems
                for part in home.parts:
                    now = assembly.placings[part.id]
                    if now != placings[part.id]:
                        placings[part.id] = now
                        placed.append(_placed(part, now))
            planes += [draw_plane(id, plane) for id, plane in built.planes.items()]
            axes += [draw_axis(id, axis) for id, axis in built.axes.items()]
            points += [draw_point(id, at) for id, at in built.points.items()]
            ucs += [draw_plane(id, plane) for id, plane in built.ucs.items()]
            for id, place in built.places.items():
                sketches.append(draw_sketch(id, place, built.sketches.get(id)))
            for id, solid in built.parts.items():
                if self._is_dropped:
                    raise Outdated
                try:
                    drawings[id] = self._drawn(id, solid) or draw(id, solid)
                except Exception as error:  # The other parts can still be shown.
                    log.exception("Something went wrong while drawing a part.")
                    message = f"This part can't be drawn: {error}"
                    problems.append(Problem(f"parts/{id}", message))
            drawn = {id: drawing.measured for id, drawing in drawings.items()}
            for document in file.documents:
                found, lost = find_notes(document, drawn.get, problems)
                notes += [mt.NotePlace(id=id, at=at) for id, at in found.items()]
                # A note that is written wrong says so already.
                known = {problem.where for problem in problems}
                problems += [it for it in lost if it.where not in known]
        except Outdated:
            raise
        except Exception as error:
            log.exception("Something went wrong while building a file.")
            problems.append(Problem("", f"This file can't be built: {error}"))
        self._ready[build] = _Ready(drawings, placings)
        if len(self._ready) > KEPT:
            del self._ready[next(iter(self._ready))]
        message = pack(
            build,
            list(drawings.values()),
            problems,
            sketches,
            planes,
            notes,
            axes,
            points,
            ucs,
            placed,
            reply_to,
        )
        return Built(build.name, build.revision, message)

    def _measure(self, question: Question) -> Answer:
        from everydaycad.measure import Exact, angle, distance, in_place

        measured = Measured(kind="measured", reply_to=question.measure.id)
        ready = self._ready[question.build]

        def find(thing: mt.Thing) -> Exact:
            exact = ready.drawings[thing.part].find(thing)
            return in_place(exact, ready.placings[thing.part])

        try:
            a, b = map(find, question.measure.items)
            measured.distance = distance(a, b)
            measured.angle = angle(a, b)
        except Exception:
            log.exception("Something went wrong while measuring.")
        return Answer(question.asker, measured)

    def _export(self, job: Export) -> Answer:
        from everydaycad.api import BuildError, Model
        from everydaycad.exporting import export
        from everydaycad.memory import Memory

        ask = job.ask
        self._memory = self._memory or Memory()
        try:
            model = Model(parse(job.data)[0], memory=self._memory)
            known = model.parts
            parts = [known[id] for id in ask.parts]
            made = export(model, ask.format, parts, fineness=ask.fineness)
        except BuildError as error:
            about = error.about or "Nothing was exported."
            return Answer(job.asker, not_exported(ask.id, about, error.problems))
        except FormatError as error:
            about = "Nothing was exported, because something in the file isn't right."
            return Answer(job.asker, not_exported(ask.id, about, error.problems))
        except Exception as error:
            log.exception("Something went wrong while exporting.")
            about = f"Nothing was exported, because something went wrong: {error}"
            return Answer(job.asker, not_exported(ask.id, about))
        reply = mt.Exported(kind="exported", reply_to=ask.id, triangles=made.triangles)
        return Answer(job.asker, _binary(reply, made.data))

    def _draw(self, job: Draw) -> Answer:
        from everydaycad.assembling import assemblies
        from everydaycad.looks import look_of
        from everydaycad.measure import in_place
        from everydaycad.picture import draw
        from everydaycad.rebuild import Outdated

        reply = without_pictures(job)
        for look, side in zip(job.looks, reply.sides, strict=True):
            try:
                file, built = self._rebuild(look.data)
                assembled = assemblies(file, built.joints, self._memory).values()
                problems = [
                    *built.problems,
                    *(problem for it in assembled for problem in it.problems),
                ]
                side.problems = [
                    mt.Problem(where=p.where, message=p.message) for p in problems
                ]
                if built.parts:
                    homes = file.documents
                    parts = {part.id: part for home in homes for part in home.parts}
                    placings = {
                        id: at for it in assembled for id, at in it.placings.items()
                    }
                    solids = [
                        in_place(solid.shape, placings[id])
                        for id, solid in built.parts.items()
                    ]
                    looks = [look_of(parts[id], i) for i, id in enumerate(built.parts)]
                    picture = draw(solids, size=PICTURE_SIZE, looks=looks)
                    text = b64encode(picture).decode()
                    side.picture = f"data:image/png;base64,{text}"
            except Outdated:
                raise
            except Exception as error:
                log.exception("Something went wrong while drawing a version.")
                message = f"This version can't be drawn: {error}"
                side.problems = [mt.Problem(where="", message=message)]
        return Answer(job.asker, reply)
