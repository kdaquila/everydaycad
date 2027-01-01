"""Builds files in a process of its own, so that saving and typing never wait for it.

A thread wouldn't do, because Open CASCADE holds Python up until it is done.

`Worker` is the server's end, and `work` is what runs in the other process. It gets one
job at a time and always sends one reply, so if it stops, that job is the one to blame.
Work that nobody waits for any more is dropped, even halfway.
"""

import asyncio
import logging
import math
import multiprocessing
import os
import signal
import time
from asyncio import FIRST_COMPLETED
from base64 import b64encode
from collections.abc import Callable, Iterable, Mapping, Sequence
from contextlib import suppress
from dataclasses import dataclass, replace
from pathlib import Path
from queue import Queue
from threading import Thread
from typing import TYPE_CHECKING, Any, Protocol

from everydaycad import message_types as mt
from everydaycad.format import FormatError, Note, Problem, check, in_words, parse
from everydaycad.imports import ImportFiles, NotImported, is_mesh, named_in
from everydaycad.imports import Stamp as ImportStamp
from everydaycad.joints import Tie
from everydaycad.message_types import Measure, Measured, Pictures, Previewed, Shapes
from everydaycad.repeating import is_of_parts
from everydaycad.syncing import sync
from everydaycad.system_libraries import MissingLibraries

if TYPE_CHECKING:
    from everydaycad.api import Model
    from everydaycad.drawing import Drawing, MeshDrawing
    from everydaycad.exporting import Exported as ExportedFile
    from everydaycad.exporting import FlatKind
    from everydaycad.format_types import EcadFile, Part, PartPlace
    from everydaycad.memory import Memory
    from everydaycad.meshes import PartMesh
    from everydaycad.naming import NamedSolid
    from everydaycad.placing import Placing
    from everydaycad.rebuild import ArrayResult, Rebuild
    from everydaycad.threads import Mark

KEPT = 4  # builds whose solids stay ready for measuring
KEPT_EARLIER = 16  # parts as they were after one of their steps, for the same
KEPT_CUTS = 4  # files as they were before one of their steps
PICTURE_SIZE = (640, 480)
PATIENCE = 5  # seconds that other work waits for a job that doesn't end
EXPORT_PATIENCE = 60  # the same for an export, as a person asked for that and waits
# A build gets another try after the others, and twice as long each time. On a slow or
# busy computer, one can take more than 5 seconds and still be fine.
MOST_TRIES = 3
TOO_SLOW = (
    "took too long, and other work waited. Undo the last change, or try again when the "
    "computer is less busy."
)
IMPORT_PATIENCE = 75  # and for the first build with an import, which has to be read
# After that, drawing one with many holes takes seconds that nothing can break into.
# Stopping the process would cost more, as it had to read the file again.
IMPORTED_PATIENCE = 30

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class Build:
    name: str
    revision: str
    data: bytes
    imports: tuple[ImportStamp | None, ...] = ()
    """Changes when a file does that parts are imported from."""
    folder: Path | None = None
    """Where those are looked for. All folders share one worker."""


@dataclass(frozen=True)
class Built:
    name: str
    revision: str
    message: bytes
    imports: tuple[ImportStamp | None, ...] = ()
    folder: Path | None = None


@dataclass(frozen=True)
class Question:
    asker: int
    measure: Measure
    build: Build
    """What to measure, in case it isn't ready any more."""


@dataclass(frozen=True)
class After:
    """A part of what is saved, as it is right after one of its steps."""

    asker: int
    ask: mt.ShowAfter
    build: Build


@dataclass(frozen=True)
class Before:
    """Parts of what is saved, as if its document ended right before a step."""

    asker: int
    ask: mt.ShowBefore
    build: Build


@dataclass(frozen=True)
class Preview:
    """A version to look at before it is saved."""

    asker: int
    id: int
    build: Build
    first: str | None = None
    """The step that someone waits for. The rest can come later."""


@dataclass(frozen=True)
class Export:
    """A file for other programs."""

    asker: int
    ask: mt.Export
    data: bytes
    folder: Path | None = None


@dataclass(frozen=True)
class Import:
    """A file to import from, to find out what is in it."""

    asker: int
    name: str
    data: bytes


@dataclass(frozen=True)
class Solid:
    """One solid in such a file."""

    name: str
    """Empty if nobody gave it a name."""
    solid: str
    material: str | None
    """One that is built in, or None if there is a new one."""
    made: dict[str, Any] | None
    """The name and the look of the new one."""


@dataclass(frozen=True)
class MeshSize:
    """What is in an STL or OBJ file."""

    size: tuple[float, float, float]
    """In whatever unit the file is in, which it doesn't say."""
    triangles: int


@dataclass(frozen=True)
class Imported:
    """What is in it, or why it can't be used."""

    solids: tuple[Solid, ...] = ()
    mesh: MeshSize | None = None
    """For a file that only has triangles. Then there are no solids."""
    warnings: tuple[str, ...] = ()
    problem: str | None = None


@dataclass(frozen=True)
class Swap:
    """A step that gets a solid from a newer file, and the names that use it.
    Its solid can be gone from either file."""

    step: str
    before: str
    now: str
    names: tuple[str, ...]


@dataclass(frozen=True)
class Versions:
    """An older file and a newer one, by their names in the folder `imports`."""

    before: str
    now: str
    steps: tuple[Swap, ...]


@dataclass(frozen=True)
class Compare:
    """To find names that would mean something else in the newer one."""

    asker: int
    files: Versions
    folder: Path | None = None


@dataclass(frozen=True)
class Compared:
    names: dict[str, str]
    """What to call those, so that they are flagged. See `elsewhere.py`."""
    problem: str | None = None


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
    folder: Path | None = None


@dataclass(frozen=True)
class Drop:
    """The job under way isn't needed any more."""


@dataclass(frozen=True)
class Dropped:
    """The reply to a job that was dropped."""


@dataclass(frozen=True)
class Answer:
    asker: int
    reply: (
        Measured
        | Pictures
        | Previewed
        | mt.Failing
        | mt.NotExported
        | Imported
        | Compared
        | bytes
    )
    is_last: bool = True
    """Whether the job is done with this."""


@dataclass(frozen=True)
class Loaded:
    """The CAD libraries are ready, or why they aren't."""

    error: str | None = None


type Job = (
    Build | Question | After | Before | Preview | Export | Draw | Import | Compare
)
type News = Built | Answer | Loaded
type Reply = Built | Answer | Dropped

ORDER = (Question, After, Before, Build, Import, Compare, Export, Preview, Draw)


def _is_urgent(job: Job) -> bool:
    """Whether it is only about one step, which someone is changing right now. Building
    what is saved goes on after that, from where it was."""
    return isinstance(job, Preview) and job.first is not None


def _turn(job: Job) -> tuple[int, bool]:
    place = ORDER.index(Build if _is_urgent(job) else type(job))
    return place, not _is_urgent(job)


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
        # The files that the process has read by now, with their folders.
        self._imported: set[tuple[Path | None, str]] = set()
        self._waiting: list[tuple[float, Job]] = []  # with when each was given
        self._stopped: list[Job] = []  # once for each time that one took too long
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
        self._imported.clear()
        context = multiprocessing.get_context("spawn")
        ours, theirs = context.Pipe()
        args = (theirs, self._load)
        process = context.Process(target=work, args=args, daemon=True)
        try:
            await asyncio.to_thread(process.start)
            theirs.close()  # Or its end would never seem to close.
            loaded = await self._receive(ours)
            self._hear(loaded or Loaded("The CAD libraries stopped while loading."))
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
                self._waiting.sort(key=lambda it: _turn(it[1]))
                return self._waiting.pop(0)[1]
            self._wake.clear()
            await self._wake.wait()

    def _forget_unwanted(self) -> None:
        for _, job in self._waiting:
            if not isinstance(job, Build) and not self._is_wanted(job):
                self._hear(_no_answer(job))
        self._waiting = [it for it in self._waiting if self._is_wanted(it[1])]
        self._stopped = [it for it in self._stopped if self._is_wanted(it)]

    async def _do(self, job: Job, pipe: Pipe) -> bool:
        """Whether the process can go on after this job."""
        started = time.monotonic()
        with suppress(OSError):  # It stopped, which `receiving` finds out too.
            await asyncio.to_thread(pipe.send, job)
        receiving = asyncio.create_task(self._receive(pipe))
        dropped = False
        used = {(_folder_of(job), name) for name in _imports_in(job)}
        while not receiving.done():
            self._wake.clear()
            self._forget_unwanted()
            # A preview can wait, so nothing else is stopped for one. Neither is it for
            # reading an import, which goes on meanwhile.
            reads = isinstance(job, Import | Compare)
            can_wait = (Preview, Import, Compare) if reads else Preview
            if _is_urgent(job):  # Or the two would go on stopping each other.
                can_wait = (Preview, Build)
            # A page that opened the same meanwhile gets the same answer.
            others = [
                it
                for it in self._waiting
                if not isinstance(it[1], can_wait) and it[1] != job
            ]
            steps_aside = bool(others) and (reads or isinstance(job, Preview))
            if isinstance(job, Build):
                steps_aside = any(_is_urgent(it) for _, it in self._waiting)
            if not dropped and (steps_aside or not self._is_wanted(job)):
                dropped = True
                with suppress(OSError):
                    await asyncio.to_thread(pipe.send, Drop())
            left = None  # A long job is left alone while nothing else waits.
            is_alone = _is_urgent(job) and not dropped and not others
            if others or (self._waiting and isinstance(job, Preview) and not is_alone):
                first = min(given for given, _ in others or self._waiting)
                is_awaited = isinstance(job, Export) and not dropped
                patience = EXPORT_PATIENCE if is_awaited else PATIENCE
                if used:
                    patience = max(patience, IMPORTED_PATIENCE)
                if not dropped and not self._imported.issuperset(used):
                    patience = IMPORT_PATIENCE
                if not dropped:
                    longer = PATIENCE * 2 ** self._stopped.count(job)
                    patience = max(patience, longer)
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
            self._imported.update(used)
            self._hear(reply)
        elif isinstance(job, After | Before | Preview | Export) and reply is None:
            what = "Exporting" if isinstance(job, Export) else "Building"
            self._hear(_no_answer(job, f"{what} this crashes the CAD engine."))
        elif isinstance(job, Import | Compare) and reply is None:
            self._hear(_no_answer(job, "Reading this crashes the CAD engine."))
        elif (
            isinstance(job, Build | Preview | Import | Compare)
            and isinstance(reply, Dropped)
            and self._is_wanted(job)
        ):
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
            about = f"{what} this takes too long."
            ask = job.ask if isinstance(job, Export) else None
            if ask and ask.format in {"stl", "3mf", "glb"} and ask.fineness != "coarse":
                about += " Try a coarser fineness."
            self._hear(_no_answer(job, about))
        elif self._stopped.count(job) == MOST_TRIES - 1:
            self._hear(_failed(job, TOO_SLOW))
        elif self._is_wanted(job):  # It gets one more try, after the others.
            self._stopped.append(job)
            self._waiting.append((time.monotonic(), job))

    async def _receive(self, pipe: Pipe) -> Any:
        # Not just `recv`, which can't be cancelled. On Windows it would wait forever if
        # the process was stopped before it took over its end, and the server with it.
        with suppress(EOFError, OSError):
            while not await asyncio.to_thread(pipe.poll, 0.2):
                pass
            got = await asyncio.to_thread(pipe.recv)
            if not isinstance(got, Answer) or got.is_last:
                return got
            self._hear(got)
            return await self._receive(pipe)
        return None


def _folder_of(job: Job) -> Path | None:
    match job:
        case Question() | After() | Before() | Preview():
            return job.build.folder
        case Import():  # It brings the file along.
            return None
        case _:
            return job.folder


def _imports_in(job: Job) -> tuple[str, ...]:
    match job:
        case Build() | Export():
            return named_in(job.data)
        case Question() | After() | Before() | Preview():
            return named_in(job.build.data)
        case Draw():
            return tuple(name for look in job.looks for name in named_in(look.data))
        case Import() | Compare():
            return ()


def _no_answer(
    job: Question | After | Before | Preview | Export | Draw | Import | Compare,
    problem: str | None = None,
) -> Answer:
    if isinstance(job, Compare):
        return Answer(job.asker, Compared({}, problem or "Nothing was compared."))
    if isinstance(job, Import):
        return Answer(job.asker, Imported(problem=problem or "Nothing was imported."))
    if isinstance(job, Export):
        return Answer(job.asker, not_exported(job.ask.id, problem or ""))
    if isinstance(job, Draw):
        return Answer(job.asker, without_pictures(job))
    if isinstance(job, After | Before):
        reply = Previewed(kind="previewed", reply_to=job.ask.id, problem=problem)
        return Answer(job.asker, reply)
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
    message = pack(build, [], [problem])
    return _built(build, message)


def _built(build: Build, message: bytes) -> Built:
    return Built(build.name, build.revision, message, build.imports, build.folder)


def to_messages(problems: Iterable[Problem]) -> list[mt.Problem]:
    return [
        mt.Problem(
            where=problem.where,
            place=problem.place or None,
            message=problem.message,
            about=problem.about or None,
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
    drawings: Sequence["Drawing | MeshDrawing"],
    problems: Iterable[Problem],
    sketches: Sequence[mt.SketchShape] = (),
    planes: Sequence[mt.PlaneShape] = (),
    axes: Sequence[mt.AxisShape] = (),
    points: Sequence[mt.PointShape] = (),
    ucs: Sequence[mt.PlaneShape] = (),
    placed: Sequence[mt.PlacedPart] = (),
    joints: Sequence[mt.JointSeat] = (),
    lofts: Sequence[mt.LoftShape] = (),
    arrays: Sequence[mt.ArrayCopies] = (),
    synced: Sequence[mt.SyncedCopies] = (),
    reply_to: int | None = None,
    ends_at: str | None = None,
    notes: Iterable[Note] = (),
) -> bytes:
    """The binary `Shapes` message. The schema says how it is laid out."""
    shapes = Shapes(
        kind="shapes",
        name=build.name,
        reply_to=reply_to,
        revision=build.revision,
        ends_at=ends_at,
        parts=[drawing.part for drawing in drawings],
        sketches=list(sketches),
        planes=list(planes) or None,
        axes=list(axes) or None,
        points=list(points) or None,
        ucs=list(ucs) or None,
        lofts=list(lofts) or None,
        placed=list(placed) or None,
        joints=list(joints) or None,
        arrays=list(arrays) or None,
        synced=list(synced) or None,
        problems=to_messages(problems),
        notes=[mt.Note(where=it.where, message=it.message) for it in notes] or None,
    )
    return _binary(shapes, *(drawing.numbers for drawing in drawings))


def _tie(tie: Tie | None) -> mt.JointTie | None:
    if tie is None:
        return None
    return mt.JointTie(
        holds=tie.kind,
        swaps=tie.swaps or None,
        lean=None if tie.lean is None else math.degrees(tie.lean),
        away=tie.away,
        faces=tie.faces or None,
    )


def _range(ends: tuple[float, float] | None) -> mt.JointRange | None:
    if ends is None:
        return None
    low, high = (end if math.isfinite(end) else None for end in ends)
    return mt.JointRange(min=low, max=high)


def _placed(part: "Part", now: "Placing") -> mt.PlacedPart:
    was, place = _told(part.place), _told(now.written())
    return mt.PlacedPart(id=part.id, was=was, place=place)


def _told(place: "PartPlace | None") -> mt.PartPlace | None:
    return mt.PartPlace.model_validate(place.model_dump()) if place else None


def _array_copies(id: str, array: "ArrayResult") -> mt.ArrayCopies:
    return mt.ArrayCopies(
        id=id,
        middle=(array.middle.X, array.middle.Y, array.middle.Z),
        copies=[
            mt.ArrayCopy(id=it.id, place=_told(it.placing.written()))
            for it in array.copies
        ],
    )


def _synced(file: "EcadFile", built: "Rebuild") -> list[mt.SyncedCopies]:
    """What the arrays of whole parts add and take out. The file here stays as it is."""
    if not any(is_of_parts(step) for home in file.documents for step in home.steps):
        return []
    found = sync(file.model_copy(deep=True), built.copies)
    return [
        mt.SyncedCopies(
            document=it.document,
            removed=it.removed,
            added=[
                mt.AddedCopy(
                    id=part.id,
                    name=part.name,
                    original=step.original,
                    array=step.array or "",
                    number=step.number or "",
                    place=_told(part.place),
                    after_part=after_part,
                    after_step=after_step,
                )
                for (after_part, part), (after_step, step) in zip(
                    it.parts, it.steps, strict=True
                )
            ],
        )
        for it in found
    ]


def with_name(built: Built, name: str) -> Built:
    """The same shapes, for a file that has another name now."""
    start = 4 + int.from_bytes(built.message[:4], "little")
    shapes = Shapes.model_validate_json(built.message[4:start])
    shapes.name = name
    message = _binary(shapes, built.message[start:])
    return replace(built, name=name, message=message)


def _export_flat(
    model: "Model", kind: "FlatKind", of: mt.Outlined | None
) -> "ExportedFile":
    from everydaycad.api import BuildError
    from everydaycad.exporting import drawn_face, export_flat

    try:
        if of and of.kind == "sketch":
            sketch = model.sketches[of.name]
            return export_flat(kind, sketch, sketch.name)
        if of and of.part:
            part = model.parts[of.part]
            return export_flat(kind, drawn_face(part, of.name), part.name)
    except (BuildError, FormatError):
        raise
    except ValueError as error:  # It is no such thing, and this says why.
        raise BuildError([], f"Nothing was exported. {error}") from None
    raise BuildError([], "Nothing was exported. Pick a sketch or a flat face.")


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
        except MissingLibraries as failure:
            log.error("%s", failure)
            error = str(failure)
        except Exception as failure:
            log.exception("The CAD libraries didn't load.")
            error = f"The CAD libraries didn't load: {failure}"
        pipe.send(Loaded(error))
        if not error:
            from everydaycad.blend import prepare

            prepare()  # Or the first fillet would wait for this.
            _Desk(pipe).work()


@dataclass(frozen=True)
class _Ready:
    """What is kept of a build, for measuring."""

    drawings: "dict[str, Drawing | MeshDrawing]"
    placings: "dict[str, Placing]"
    """Where each part is, seen from where it was drawn."""


@dataclass(frozen=True)
class _Cut:
    """A file with one document that ends before one of its steps."""

    build: Build
    at: tuple[str, str]
    """That document and step."""
    file: "EcadFile"
    problems: list[Problem]
    """What `check` says about it."""
    drawings: "dict[str, Drawing | MeshDrawing | None]"
    """Nothing for a part that isn't there by then."""


@dataclass(frozen=True)
class _Earlier:
    """What there is right after one step."""

    drawings: "Mapping[str, Drawing | MeshDrawing]"
    """Only the part of the step, or none if nothing was made of it by then."""
    problems: tuple[Problem, ...]
    notes: tuple[Note, ...]


class _Desk:
    """Does the jobs one by one."""

    def __init__(self, pipe: Pipe) -> None:
        self._pipe = pipe
        self._imports = ImportFiles()  # Those of the job under way.
        self._jobs = Queue[Job]()
        self._is_dropped = False
        self._ready: dict[Build, _Ready] = {}
        self._earlier: dict[tuple[Build, str, str], _Earlier] = {}
        self._whole: tuple[Build, EcadFile] | None = None
        """What was read last to cut it short."""
        self._cuts: list[_Cut] = []
        self._ended: Drawing | MeshDrawing | None = None
        """The last part that was drawn before all of its steps were carried out."""
        self._memory: Memory | None = None  # made once the CAD libraries are there

    def work(self) -> None:
        # Another thread, so that `Drop` is seen while a job is under way.
        Thread(target=self._listen, daemon=True).start()
        while True:
            self._pipe.send(self._do(self._jobs.get()))

    def _do(self, job: Job) -> Reply:
        from everydaycad.rebuild import Outdated

        self._imports = ImportFiles(_folder_of(job))
        try:
            if isinstance(job, Build):
                return self._build(job)
            if isinstance(job, Draw):
                return self._draw(job)
            if isinstance(job, Preview):
                built = self._build(
                    job.build, job.id, job.first, lambda step: self._stumble(job, step)
                )
                return Answer(job.asker, built.message)
            if isinstance(job, After):
                return self._show_after(job)
            if isinstance(job, Before):
                return self._show_before(job)
            if isinstance(job, Export):
                return self._export(job)
            if isinstance(job, Import):
                return self._import(job)
            if isinstance(job, Compare):
                return self._compare(job)
            if job.build not in self._ready:
                self._build(job.build)
            return self._measure(job)
        except Outdated:
            return Dropped()

    def _stumble(self, job: Preview, step: str) -> None:
        """Say already that the step someone waits for doesn't work so far."""
        if step == job.first and not self._is_dropped:
            failing = mt.Failing(kind="failing", reply_to=job.id)
            self._pipe.send(Answer(job.asker, failing, is_last=False))

    def _listen(self) -> None:
        with suppress(EOFError, OSError):
            while True:
                job: Job | Drop = self._pipe.recv()
                self._is_dropped = isinstance(job, Drop)
                if not isinstance(job, Drop):
                    self._jobs.put(job)
        # The server is gone, however it ended. A build may never notice by itself.
        os._exit(0)

    def _rebuild(
        self,
        data: bytes,
        first: str | None = None,
        only: tuple[str, str] | None = None,
        stumble: Callable[[str], None] = lambda _: None,
    ) -> "tuple[EcadFile, Rebuild]":
        from everydaycad.memory import Memory
        from everydaycad.rebuild import rebuild

        self._memory = self._memory or Memory()
        file, found = parse(data)
        built = rebuild(
            file,
            lambda: self._is_dropped,
            self._memory,
            found,
            self._imports,
            first,
            only,
            stumble,
        )
        return file, built

    def _import(self, job: Import) -> Answer:
        from everydaycad.importing import MESH_READER, READER
        from everydaycad.rebuild import Outdated

        def keep_going() -> None:
            if self._is_dropped:
                raise Outdated

        try:
            held = ImportFiles(held={job.name: job.data})
            if is_mesh(job.name):
                found = MESH_READER.contents(job.name, held, keep_going)
                size = MeshSize(found.mesh.size, len(found))
                warnings = tuple(found.warnings())
                return Answer(job.asker, Imported(mesh=size, warnings=warnings))
            contents = READER.contents(job.name, held, keep_going)
        except NotImported as error:
            return Answer(job.asker, Imported(problem=str(error)))
        except Outdated:
            raise
        except Exception as error:
            log.exception("Something went wrong while reading a file to import.")
            return Answer(job.asker, Imported(problem=f"That can't be read: {error}"))
        solids = tuple(
            Solid(it.name, it.solid, it.material.material, it.material.made)
            for it in contents.solids
        )
        return Answer(job.asker, Imported(solids, warnings=tuple(contents.warnings())))

    def _compare(self, job: Compare) -> Answer:
        from everydaycad.elsewhere import elsewhere
        from everydaycad.importing import READER
        from everydaycad.rebuild import Outdated

        def keep_going() -> None:
            if self._is_dropped:
                raise Outdated

        found: dict[str, str] = {}
        try:
            before = READER.contents(job.files.before, self._imports, keep_going)
            now = READER.contents(job.files.now, self._imports, keep_going)
            for swap in job.files.steps:
                old, new = before.solid(swap.before), now.solid(swap.now)
                found |= elsewhere(swap.step, old, new, swap.names, keep_going)
        except NotImported as error:
            return Answer(job.asker, Compared({}, str(error)))
        except Outdated:
            raise
        except Exception as error:
            log.exception("Something went wrong while comparing two imports.")
            problem = f"Those files can't be compared: {error}"
            return Answer(job.asker, Compared({}, problem))
        return Answer(job.asker, Compared(found))

    def _drawn(
        self, id: str, solid: "NamedSolid | PartMesh", marks: "tuple[Mark, ...]"
    ) -> "Drawing | MeshDrawing | None":
        """The drawing that was made of this very solid with the same threads, if it is
        still there."""
        known = [ready.drawings.get(id) for ready in self._ready.values()]
        if self._ended and self._ended.part.id == id:
            known.append(self._ended)
        for earlier in (*self._earlier.values(), *self._cuts):
            known.append(earlier.drawings.get(id))
        for drawing in known:
            if drawing and drawing.source is solid and drawing.marks == marks:
                return drawing
        return None

    def _end_at(self, build: Build, built: "Rebuild", reply_to: int | None) -> Built:
        """Only the part of the step that this ends at. It isn't kept for measuring."""
        from everydaycad.drawing import draw, draw_loft

        step = built.ends_at
        problems = list(built.problems)
        for id, solid in built.parts.items():
            marks = built.threads.get(id, ())
            try:
                self._ended = self._drawn(id, solid, marks) or draw(id, solid, marks)
            except Exception as error:
                log.exception("Something went wrong while drawing a part.")
                message = f"This part can't be drawn: {error}"
                problems.append(Problem(f"parts/{id}", message))
                self._ended = None
        loft, array = built.lofts.get(step), built.arrays.get(step)
        message = pack(
            build,
            [self._ended] if self._ended and built.parts else [],
            problems,
            lofts=[draw_loft(step, loft.lines())] if loft else [],
            arrays=[_array_copies(step, array)] if array else [],
            reply_to=reply_to,
            ends_at=step,
            notes=built.notes,
        )
        return _built(build, message)

    def _build(
        self,
        build: Build,
        reply_to: int | None = None,
        first: str | None = None,
        stumble: Callable[[str], None] = lambda _: None,
    ) -> Built:
        from everydaycad.assembling import assemblies
        from everydaycad.drawing import (
            draw,
            draw_axis,
            draw_loft,
            draw_mesh,
            draw_plane,
            draw_point,
            draw_sketch,
        )
        from everydaycad.meshes import PartMesh
        from everydaycad.placing import Placing, in_wholes
        from everydaycad.rebuild import Outdated

        drawings: dict[str, Drawing | MeshDrawing] = {}
        placings: dict[str, Placing] = {}
        sketches: list[mt.SketchShape] = []
        planes: list[mt.PlaneShape] = []
        axes: list[mt.AxisShape] = []
        points: list[mt.PointShape] = []
        ucs: list[mt.PlaneShape] = []
        placed: list[mt.PlacedPart] = []
        arrays: list[mt.ArrayCopies] = []
        synced: list[mt.SyncedCopies] = []
        joints: list[mt.JointSeat] = []
        lofts: list[mt.LoftShape] = []
        problems: list[Problem] = []
        notes: list[Note] = []
        try:
            file, built = self._rebuild(build.data, first, stumble=stumble)
            if built.ends_at:
                return self._end_at(build, built, reply_to)
            problems += built.problems
            notes += built.notes
            homes = file.documents
            placings = {it.id: Placing.of(it.place) for at in homes for it in at.parts}
            for id, on in built.joints.items():
                a, b = (draw_plane(id, plane).plane for plane in on)
                limits = built.limits.get(id, {})
                turns, slides = limits.get("angle"), limits.get("distance")
                seat = mt.JointSeat(
                    id=id,
                    on=(a, b),
                    turns=_range(turns),
                    slides=_range(slides),
                    tie=_tie(built.ties.get(id)),
                )
                joints.append(seat)
            assembled = assemblies(
                file, built.joints, built.limits, built.ties, self._memory
            )
            for home in homes:
                assembly = assembled[home.id]
                problems += assembly.problems
                for part in home.parts:
                    now = assembly.placings[part.id]
                    if now != placings[part.id]:
                        placings[part.id] = now
                        placed.append(_placed(part, now))
            arrays += [_array_copies(id, it) for id, it in built.arrays.items()]
            synced += _synced(file, built)
            planes += [draw_plane(id, plane) for id, plane in built.planes.items()]
            axes += [draw_axis(id, axis) for id, axis in built.axes.items()]
            points += [draw_point(id, at) for id, at in built.points.items()]
            ucs += [draw_plane(id, plane) for id, plane in built.ucs.items()]
            lofts += [draw_loft(id, it.lines()) for id, it in built.lofts.items()]
            # Before the combine that used them up, they are where that has them.
            placings |= {
                id: at for it in homes for id, at in in_wholes(it, placings).items()
            }
            for id, place in built.places.items():
                sketches.append(draw_sketch(id, place, built.sketches.get(id)))
            for id, solid in (*built.parts.items(), *built.meshes.items()):
                if self._is_dropped:
                    raise Outdated
                try:
                    marks = built.threads.get(id, ())
                    drawings[id] = self._drawn(id, solid, marks) or (
                        draw_mesh(id, solid)
                        if isinstance(solid, PartMesh)
                        else draw(id, solid, marks)
                    )
                except Exception as error:  # The other parts can still be shown.
                    log.exception("Something went wrong while drawing a part.")
                    message = f"This part can't be drawn: {error}"
                    problems.append(Problem(f"parts/{id}", message))
            problems = in_words(file, problems)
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
            axes,
            points,
            ucs,
            placed,
            joints,
            lofts,
            arrays,
            synced,
            reply_to,
            notes=notes,
        )
        return _built(build, message)

    def _after(self, build: Build, at: mt.StepAt) -> "_Earlier":
        """The part of a step, as it is right after that."""
        from everydaycad.drawing import draw

        key = (build, at.document, at.step)
        if key in self._earlier:
            return self._earlier[key]
        built = self._rebuild(build.data, only=(at.document, at.step))[1]
        drawings = {
            id: self._drawn(id, solid, marks := built.threads.get(id, ()))
            or draw(id, solid, marks)
            for id, solid in built.parts.items()
        }
        self._earlier[key] = _Earlier(
            drawings, tuple(built.problems), tuple(built.notes)
        )
        if len(self._earlier) > KEPT_EARLIER:
            del self._earlier[next(iter(self._earlier))]
        return self._earlier[key]

    def _show_after(self, job: After) -> Answer:
        from everydaycad.rebuild import Outdated

        at = job.ask.at
        try:
            earlier = self._after(job.build, at)
        except Outdated:
            raise
        except Exception as error:
            log.exception("Something went wrong while building a part up to a step.")
            return _no_answer(job, f"That can't be shown: {error}")
        message = pack(
            job.build,
            list(earlier.drawings.values()),
            earlier.problems,
            reply_to=job.ask.id,
            ends_at=at.step,
            notes=earlier.notes,
        )
        return Answer(job.asker, message)

    def _cut(self, build: Build, at: mt.StepAt) -> _Cut:
        """The file without this step and all later ones of its document."""
        for known in self._cuts:
            if known.build == build and known.at == (at.document, at.step):
                return known
        # Reading it takes longer than all the rest, and someone who drags through the
        # steps asks again and again.
        if not self._whole or self._whole[0] != build:
            self._whole = build, parse(build.data)[0]
        whole = self._whole[1]
        home = next(it for it in whole.documents if it.id == at.document)
        place = next(i for i, it in enumerate(home.steps) if it.id == at.step)
        # Joints are about finished parts, and never change a shape.
        cut_short = home.model_copy(
            update={"steps": home.steps[:place], "joints": [], "rigid_groups": None}
        )
        documents = [cut_short if it is home else it for it in whole.documents]
        file = whole.model_copy(update={"documents": documents})
        cut = _Cut(build, (at.document, at.step), file, check(file), {})
        self._cuts = [*self._cuts[1 - KEPT_CUTS :], cut]
        return cut

    def _before(
        self, build: Build, at: mt.StepAt, parts: Iterable[str]
    ) -> "dict[str, Drawing | MeshDrawing]":
        """These parts as they are right before a step, without those that aren't there
        by then."""
        from everydaycad.drawing import draw, draw_mesh
        from everydaycad.memory import Memory
        from everydaycad.meshes import PartMesh
        from everydaycad.rebuild import rebuild

        cut = self._cut(build, at)
        asked = [*dict.fromkeys(parts)]
        if missing := [id for id in asked if id not in cut.drawings]:
            self._memory = self._memory or Memory()
            built = rebuild(
                cut.file,
                lambda: self._is_dropped,
                self._memory,
                cut.problems,
                self._imports,
                wanted=missing,
            )
            for id in missing:
                solid = built.parts.get(id, built.meshes.get(id))
                if solid is None:
                    cut.drawings[id] = None
                    continue
                marks = built.threads.get(id, ())
                cut.drawings[id] = self._drawn(id, solid, marks) or (
                    draw_mesh(id, solid)
                    if isinstance(solid, PartMesh)
                    else draw(id, solid, marks)
                )
        return {id: it for id in asked if (it := cut.drawings[id])}

    def _show_before(self, job: Before) -> Answer:
        from everydaycad.rebuild import Outdated

        try:
            found = self._before(job.build, job.ask.at, job.ask.parts)
        except Outdated:
            raise
        except Exception as error:
            log.exception("Something went wrong while building a part of a file.")
            return _no_answer(job, f"That can't be shown: {error}")
        message = pack(job.build, [*found.values()], [], reply_to=job.ask.id)
        return Answer(job.asker, message)

    def _measure(self, question: Question) -> Answer:
        from everydaycad.measure import Exact, angle, distance, in_place
        from everydaycad.rebuild import Outdated

        measured = Measured(kind="measured", reply_to=question.measure.id)
        ready = self._ready[question.build]

        items, before = question.measure.items, question.measure.before

        def find(thing: mt.Thing) -> Exact:
            drawing = drawings[thing.part]
            exact = drawing.find(thing)
            return in_place(exact, ready.placings[thing.part])

        try:
            drawings = (
                self._before(question.build, before, [it.part for it in items])
                if before
                else ready.drawings
            )
            a, b = map(find, items)
            measured.distance = distance(a, b)
            measured.angle = angle(a, b)
        except Outdated:
            raise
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
            file = parse(job.data)[0]
            model = Model(file, memory=self._memory, folder=self._imports.beside)
            if ask.format == "svg" or ask.format == "dxf":
                made = _export_flat(model, ask.format, ask.outline)
            else:
                known = model.parts
                parts = [known[id] for id in ask.parts or []]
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
        reply = mt.Exported(
            kind="exported",
            reply_to=ask.id,
            triangles=made.triangles,
            size=made.size,
        )
        return Answer(job.asker, _binary(reply, made.data))

    def _draw(self, job: Draw) -> Answer:
        from everydaycad.assembling import assemblies
        from everydaycad.materials import dressed
        from everydaycad.measure import in_place
        from everydaycad.picture import draw
        from everydaycad.rebuild import Outdated

        reply = without_pictures(job)
        for look, side in zip(job.looks, reply.sides, strict=True):
            try:
                file, built = self._rebuild(look.data)
                assembled = assemblies(
                    file,
                    built.joints,
                    built.limits,
                    built.ties,
                    self._memory,
                ).values()
                more = [problem for it in assembled for problem in it.problems]
                side.problems = to_messages([*built.problems, *in_words(file, more)])
                if built.parts or built.meshes:
                    parts = dressed(file)
                    placings = {
                        id: at for it in assembled for id, at in it.placings.items()
                    }
                    order = [*built.parts, *built.meshes]
                    solids = [
                        built.meshes[id].mesh.moved(placings[id])
                        if id in built.meshes
                        else in_place(built.parts[id].shape, placings[id])
                        for id in order
                    ]
                    looks = [parts[id].look for id in order]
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
