"""Gets the solids out of STEP files, with names for their faces and edges.

`reading.py` does the reading, in a process of its own. This says in plain words what
went wrong there, and makes parts of what came back. `meshes.py` reads STL and OBJ
files, and the readers at the end here remember what was in each file.
"""

from collections import OrderedDict
from collections.abc import Callable, Sequence
from concurrent.futures import Future
from contextlib import suppress
from dataclasses import dataclass, replace
from functools import cached_property
from io import BytesIO
from pathlib import Path
from threading import Lock, Thread
from typing import Any

from build123d import Compound, Edge, Face, Solid
from nanocct import TopoDS
from nanocct.BinTools import BinTools
from nanocct.NCollection import (
    NCollection_IndexedMap__TopoDS_Shape__TopTools_ShapeMapHasher as Numbered,
)
from nanocct.TopAbs import TopAbs_ShapeEnum
from nanocct.TopExp import TopExp

from everydaycad.format_types import Part
from everydaycad.helper import Helper, TookTooLong
from everydaycad.imports import ImportFiles, NotImported, Stamp, missing
from everydaycad.kept import sha256
from everydaycad.looks import MATERIALS, look_of
from everydaycad.meshes import MeshContents, read_mesh
from everydaycad.naming import NamedSolid
from everydaycad.shapes import find_shapes

PATIENCE = 60  # seconds that it may work on reading one file
BIG = 5 * 1024 * 1024  # bytes. The helper would keep the memory it took for these.

WHY = {
    "unreadable": "That STEP file is broken, or only half there. Export it again.",
    "links": "That STEP file only points to other files for some of its parts. Export "
    "all of it as one file.",
    "nothing": "There is no solid in that STEP file.",
    "surfaces": "That STEP file only has surfaces, and no solid. Close them where it "
    "was made, and export it as a solid.",
    "many": "There is too much in that STEP file. Export only the parts you need.",
    "busy": "The computer was too busy to read that file, so it was stopped. Close "
    "other programs, and try again.",
    "slow": f"That STEP file takes more than {PATIENCE} seconds to read, so it was "
    "stopped. Export only the parts you need.",
    "crashed": "Open CASCADE crashes on that STEP file. Export it again, or in another "
    "way.",
}


class _Unlucky(NotImported):
    """It can go better another time."""


_helper = Helper("reading.py", "reads STEP files")


@dataclass(frozen=True)
class ImportedSolid:
    """One solid of a file, before any step has it."""

    name: str
    """What it is called there. Empty if nobody gave it a name."""
    solid: str
    """What a step calls it. No other in the file has the same."""
    color: str | None
    """None too if it is the color that its material has anyway."""
    material: str | None
    """Only one that EverydayCAD knows."""
    is_broken: bool
    """Whether Open CASCADE finds something wrong with it. It can still be looked at."""
    shape: Solid | Compound
    faces: Sequence[tuple[Face, list[str]]]
    """With what each lies on, and that with its middle and size. Curved ones only have
    the second."""
    edges: Sequence[tuple[Edge, str | None]]

    def named(
        self, step: str, keep_going: Callable[[], None] = lambda: None
    ) -> NamedSolid:
        """The part that a step with this id makes. The first time takes seconds for a
        big one. `keep_going` can raise something to stop waiting."""
        faces, edges = _wait(self._names, keep_going)
        return NamedSolid(
            self.shape,
            {face: [f"{step}/{name}" for name in names] for face, names in faces},
            (step,),
            {edge: [f"{step}/{name}"] for edge, name in edges},
        )

    @cached_property
    def _names(self) -> "Future[_Names]":
        return _start(self._find_names)

    def _find_names(self) -> "_Names":
        """What a face lies on is enough, unless nothing tells it apart from another
        one. The longer names lose their face sooner in a newer file, so only those that
        need one have it.

        Names that say near which piece of a face something is came later. They don't
        count here, or files from before would lose the longer names that they use."""
        plain = [(face, names[:1]) for face, names in self.faces]
        solid = NamedSolid(
            self.shape,
            {face: [f"x/{it}" for it in its] for face, its in plain},
            ("x",),
            {},
        )
        alike = {
            raw
            for found in find_shapes(solid, by_piece=False).faces
            if not found.lasting
            for raw in solid.raw_faces_in[found.shape]
        }
        faces = [
            (face, names if face in alike else names[:1]) for face, names in self.faces
        ]
        solid = replace(
            solid, raw_names={face: [f"x/{it}" for it in its] for face, its in faces}
        )
        alike_edges = {
            raw
            for found in find_shapes(solid, by_piece=False).edges
            # The pieces of a split edge had names of their own before they were one.
            if not found.lasting or len(found.pieces) > 1
            for piece, _ in found.pieces
            for raw in solid.raw_edges_in[piece]
        }
        edges = [(edge, name) for edge, name in self.edges if name]
        return faces, [(edge, name) for edge, name in edges if edge in alike_edges]


type _Names = tuple[list[tuple[Face, list[str]]], list[tuple[Edge, str]]]


def _start[T](work: Callable[[], T]) -> Future[T]:
    future = Future[T]()

    def carry_out() -> None:
        try:
            future.set_result(work())
        except BaseException as error:
            future.set_exception(error)

    Thread(target=carry_out, daemon=True).start()
    return future


def _wait[T](future: Future[T], keep_going: Callable[[], None]) -> T:
    while True:
        keep_going()
        with suppress(TimeoutError):
            return future.result(0.05)


def patiently[T](work: Callable[[], T], keep_going: Callable[[], None]) -> T:
    """Does something long in another thread. `keep_going` can raise something to stop
    waiting for it."""
    return _wait(_start(work), keep_going)


@dataclass(frozen=True)
class Contents:
    """What there is in a file."""

    sha256: str
    """Of the file."""
    solids: Sequence[ImportedSolid]
    loose: int
    """How many faces were left out, as they aren't part of a solid."""

    def __len__(self) -> int:
        return 1 + sum(len(it.faces) for it in self.solids)

    def solid(self, called: str) -> ImportedSolid | None:
        return next((it for it in self.solids if it.solid == called), None)

    def warnings(self) -> list[str]:
        """What someone should know about it, in plain words."""
        said: list[str] = []
        if self.loose:
            faces = "1 face" if self.loose == 1 else f"{self.loose} faces"
            said.append(f"{faces} left out, as no solid has them.")
        if broken := [it for it in self.solids if it.is_broken]:
            which = ", ".join(it.solid for it in broken[:5])
            more = f" and {len(broken) - 5} more" if broken[5:] else ""
            message = (
                f"Broken in the file: {which}{more}. It may not show, and building "
            )
            said.append(f"{message}on it or exporting it may not work.")
        return said


def read_step(data: bytes) -> Contents:
    """Every solid in a STEP file. Raises `NotImported` if it can't be used."""
    job = {"seconds": PATIENCE}
    try:
        try:
            reply, shapes = _helper.ask(job, data)
        except EOFError:  # Something else may have stopped it. A real crash comes back.
            reply, shapes = _helper.ask(job, data)
    except TookTooLong as error:
        raise _Unlucky(WHY["busy" if error.was_busy else "slow"]) from None
    except EOFError:
        raise _Unlucky(WHY["crashed"]) from None
    if len(data) > BIG:
        _helper.stop()
    if "why" in reply:
        raise NotImported(WHY[reply["why"]])
    whole = TopoDS.TopoDS_Shape()
    BinTools.Read_s(whole, BytesIO(shapes))
    pieces = TopoDS.TopoDS_Iterator(whole)
    solids: list[ImportedSolid] = []
    for about in reply["solids"]:
        solids.append(_solid(pieces.Value(), about))
        pieces.Next()
    return Contents(sha256(data), solids, reply["loose"])


def _solid(shape: TopoDS.TopoDS_Shape, about: dict[str, Any]) -> ImportedSolid:
    is_one = shape.ShapeType() == TopAbs_ShapeEnum.TopAbs_SOLID
    faces = _numbered(shape, TopAbs_ShapeEnum.TopAbs_FACE)
    edges = _numbered(shape, TopAbs_ShapeEnum.TopAbs_EDGE)
    material, color = about["material"], about["color"]
    if material not in MATERIALS:
        material = None
    elif color and _is_same_color(color, _color_of(material)):
        color = None
    return ImportedSolid(
        about["name"],
        about["solid"],
        color,
        material,
        about["is_broken"],
        Solid(TopoDS.Solid(shape)) if is_one else Compound(TopoDS.Compound(shape)),
        [
            (Face(TopoDS.Face(face)), names)
            for face, names in zip(faces, about["faces"], strict=True)
        ],
        [
            (Edge(TopoDS.Edge(edge)), name)
            for edge, name in zip(edges, about["edges"], strict=True)
        ],
    )


def _color_of(material: str) -> str:
    part = Part.model_validate({"id": "x", "name": "x", "material": material})
    return look_of(part, 0).color


def _is_same_color(a: str, b: str) -> bool:
    """Files hold colors with less than full precision."""
    pairs = zip(bytes.fromhex(a[1:]), bytes.fromhex(b[1:]), strict=True)
    return all(abs(x - y) <= 1 for x, y in pairs)


def _numbered(
    shape: TopoDS.TopoDS_Shape, kind: TopAbs_ShapeEnum
) -> list[TopoDS.TopoDS_Shape]:
    found = Numbered()
    TopExp.MapShapes_s(shape, kind, found)
    return [found.FindKey(at) for at in range(1, found.Extent() + 1)]


MOST_FACES = 200_000
"""How many faces all that was read can have together, before the oldest goes."""
MOST_TRIANGLES = 3_000_000
"""The same for the triangles of meshes."""


class Reader[T: Contents | MeshContents]:
    """Reads each file only once, and never makes anyone wait who has lost interest."""

    def __init__(self, read: Callable[[str, bytes], T], most: int) -> None:
        """`read` is given the name and what is in the file. `most` is how long all that
        is remembered can be together."""
        self._read_one = read
        self._most = most
        self._read = OrderedDict[str, Future[T]]()  # by the SHA-256 and ending
        self._known: dict[tuple[str, Stamp], str] = {}
        self._lock = Lock()

    def contents(
        self,
        name: str,
        files: ImportFiles,
        keep_going: Callable[[], None] = lambda: None,
    ) -> T:
        """`keep_going` can raise something to stop waiting. The reading itself goes on
        then, for whoever asks next. Raises `NotImported` if it can't be used."""
        stamp = files.stamp(name)
        if stamp is None:
            raise missing(name)
        with self._lock:
            future = self._read.get(self._known.get((name, stamp), ""))
        if future is None:
            data = files.load(name)
            # The same text can be broken as one kind of file and fine as another.
            digest = f"{sha256(data)}{Path(name).suffix}"
            with self._lock:
                self._known[name, stamp] = digest
                future = self._read.get(digest)
                if future is None:
                    future = self._read[digest] = Future[T]()
                    work = (name, digest, future, data)
                    Thread(target=self._carry_out, args=work, daemon=True).start()
        return _wait(future, keep_going)

    def _carry_out(
        self, name: str, digest: str, future: Future[T], data: bytes
    ) -> None:
        try:
            contents = self._read_one(name, data)
        except BaseException as error:
            # The same file would only fail again, unless the computer was too busy.
            if not isinstance(error, NotImported) or isinstance(error, _Unlucky):
                with self._lock:
                    self._read.pop(digest, None)
            future.set_exception(error)
        else:
            future.set_result(contents)
            with self._lock:
                self._make_room(digest)

    def _make_room(self, newest: str) -> None:
        sizes = {
            digest: len(future.result())
            for digest, future in self._read.items()
            if future.done() and not future.exception()
        }
        for digest, size in list(sizes.items()):
            if sum(sizes.values()) <= self._most:
                return
            if digest != newest and size:
                del self._read[digest], sizes[digest]


READER = Reader(lambda _, data: read_step(data), MOST_FACES)
"""What this process has read. A file is the same whichever model uses it."""
MESH_READER = Reader(read_mesh, MOST_TRIANGLES)
