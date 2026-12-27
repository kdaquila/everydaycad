"""Solids whose faces have names, and the steps that keep those names.

Edges that a sketch point made have a name too. `shapes.py` names the other edges, and
the corners, after the faces that meet there.

A side whose line has a name of its own has both: `plate/l1` and `plate/felt seat`. The
one with the id always comes first, as it never changes.

Open CASCADE reports what each step made or changed. build123d drops part of that,
so the steps here call it directly. See "Lasting names" in `docs/engine-findings.md`.
"""

import re
from collections.abc import Callable, Iterable, Mapping, Sequence, Set
from dataclasses import dataclass
from functools import cached_property
from typing import Literal

from build123d import Compound, Edge, Face, Solid, Vector, Vertex
from nanocct import TopoDS
from nanocct.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
from nanocct.BRepPrimAPI import BRepPrimAPI_MakePrism
from nanocct.BRepTools import BRepTools_History
from nanocct.gp import gp_Vec
from nanocct.NCollection import NCollection_List
from nanocct.ShapeUpgrade import ShapeUpgrade_UnifySameDomain


@dataclass(frozen=True)
class NamedSolid:
    """A part. `shape` and `names` are what to show, measure and export.

    The steps work on `raw`, where faces that lie flush are still apart. Otherwise a
    name could end up on the rest of a face after its own piece is cut away.
    """

    raw: Solid | Compound
    """A compound when the part is in separate pieces."""
    raw_names: dict[Face, list[str]]
    steps: tuple[str, ...]
    """The steps that made it, in order."""
    raw_edges: dict[Edge, list[str]]
    """The edges between two sides of an extrude, named after the sketch point that made
    them, such as plate/p2."""
    kept: tuple[Edge, ...] = ()
    """The lines to keep in `shape` between faces that lie flush, as long as they still
    keep two faces apart."""

    @cached_property
    def _merged(
        self,
    ) -> tuple[Solid | Compound, dict[Face, list[str]], dict[Edge, list[str]]]:
        work = _unify(self.raw)
        if self.kept and (kept := self._separating(work.History())):
            work = _unify(self.raw, kept)
        shape = work.Shape()
        merged = (
            Solid(TopoDS.Solid(shape))
            if isinstance(self.raw, Solid)
            else Compound(TopoDS.Compound(shape))
        )
        history = work.History()
        names = _pass_on(self.raw_names.items(), merged.faces(), history.Modified)
        edges = _pass_on(self.raw_edges.items(), merged.edges(), history.Modified)
        for one in (*names.values(), *edges.values()):
            one.sort(key=self.age)
        return merged, names, edges

    def _separating(self, history: BRepTools_History) -> list[Edge]:
        """The kept lines that have another face on each side, once all else is merged.

        A later step can join the two sides round the end of a line. It would then stop
        in the middle of a face, which Open CASCADE makes a broken solid of. `history`
        is that of merging without any lines, and tells which faces lie flush.
        """

        def whole(face: Face) -> Face:
            pieces = [Face(TopoDS.Face(it)) for it in history.Modified(face.wrapped)]
            return pieces[0] if pieces else face

        flush = {face: whole(face) for face in self.raw_names}
        beside: dict[Edge, list[Face]] = {}
        for face in flush:
            for edge in face.edges():
                beside.setdefault(edge, []).append(face)
        kept = set(self.kept)
        joined: dict[Face, list[Face]] = {face: [] for face in flush}
        for edge, faces in beside.items():
            if (
                edge not in kept
                and len(faces) == 2
                and flush[faces[0]] == flush[faces[1]]
            ):
                joined[faces[0]].append(faces[1])
                joined[faces[1]].append(faces[0])
        group: dict[Face, int] = {}
        for number, start in enumerate(flush):
            waiting = [start]
            while waiting:
                face = waiting.pop()
                if face not in group:
                    group[face] = number
                    waiting += joined[face]
        return [
            edge
            for edge in self.kept
            if len({group[face] for face in beside.get(edge, [])}) > 1
        ]

    def age(self, name: str) -> tuple[int, bool, str]:
        """Sorts names by the step that made them, and those with an id before those
        that people gave. The first is the one to go by, as later steps can only add
        names after it."""
        step, _, own = name.partition("/")
        age = self.steps.index(step) if step in self.steps else -1
        return age, not re.fullmatch("top|bottom|[a-z]+[0-9]+", own), name

    @property
    def shape(self) -> Solid | Compound:
        return self._merged[0]

    @property
    def names(self) -> dict[Face, list[str]]:
        """The names of every face. Faces that lie flush are one face with all their
        names, and a face that was split passes its name to every piece."""
        return self._merged[1]

    @property
    def edge_names(self) -> dict[Edge, list[str]]:
        """The same for every edge. Most have none of their own."""
        return self._merged[2]


def extrude(
    step: str,
    face: Face,
    edges: Mapping[str, Edge],
    points: Mapping[str, Vertex],
    way: Vector,
    *,
    reverse: bool,
    called: Mapping[str, str] | None = None,
) -> NamedSolid:
    """Push a flat face along `way`.

    "top" is the end on the side the sketch faces, whichever way it was pushed. A side
    is named after its line or circle, such as `plate/l1`, and the edge between two
    sides after their point, such as `plate/p1`. `called` has the names that people gave
    to lines and circles, by id.
    """
    prism = BRepPrimAPI_MakePrism(face.wrapped, gp_Vec(way.X, way.Y, way.Z))
    solid = Solid(TopoDS.Solid(prism.Shape()))
    near, far = _face(prism.FirstShape()), _face(prism.LastShape())
    made = {(near if reverse else far): "top", (far if reverse else near): "bottom"}
    for id, edge in edges.items():
        made |= {_face(side): id for side in prism.Generated(edge.wrapped)}
    names = {f: [f"{step}/{made[f]}"] for f in solid.faces()}
    for face_names, id in zip(names.values(), map(made.get, names), strict=True):
        if called and id in called:
            face_names.append(f"{step}/{called[id]}")
    rising = {
        Edge(TopoDS.Edge(edge)): [f"{step}/{id}"]
        for id, point in points.items()
        for edge in prism.Generated(point.wrapped)
    }
    return NamedSolid(solid, names, (step,), rising)


def combine(
    operation: Literal["add", "cut"],
    first: NamedSolid,
    others: Sequence[NamedSolid],
    *,
    keep_lines: bool = False,
) -> NamedSolid | None:
    """Join solids, or cut the others out of the first. None if nothing is left.

    `keep_lines` keeps the lines where the others meet the first, between flush faces.
    """
    work = BRepAlgoAPI_Fuse() if operation == "add" else BRepAlgoAPI_Cut()
    work.SetArguments(_shapes([first]))
    work.SetTools(_shapes(others))
    work.Build()
    if not work.IsDone() or work.HasErrors():
        raise RuntimeError("the solids can't be combined")

    result = Compound(TopoDS.Compound(work.Shape()))

    def gone(thing: Face | Edge) -> bool:
        return work.IsDeleted(thing.wrapped)

    def faces(solids: Iterable[NamedSolid]) -> list[tuple[Face, list[str]]]:
        return [it for one in solids for it in one.raw_names.items() if not gone(it[0])]

    names = _pass_on(faces([first]), result.faces(), work.Modified)
    before = {face for face, own in names.items() if own} if keep_lines else set[Face]()
    added = _pass_on(faces(others), names, work.Modified, before)
    for face, more in added.items():
        names[face] += [name for name in more if name not in names[face]]

    every = (first, *others)
    edges = [it for one in every for it in one.raw_edges.items() if not gone(it[0])]
    edge_names = _pass_on(edges, result.edges(), work.Modified)
    marks = [(edge, ["kept"]) for one in every for edge in one.kept if not gone(edge)]
    kept = _pass_on(marks, result.edges(), work.Modified)
    lines = {edge for edge, mark in kept.items() if mark}
    if keep_lines:
        lines |= _edges(before) & _edges(names.keys() - before)

    solids = result.solids()
    if not solids:
        return None
    return NamedSolid(
        solids[0] if len(solids) == 1 else result,
        names,
        tuple(dict.fromkeys(step for solid in every for step in solid.steps)),
        {edge: names for edge, names in edge_names.items() if names},
        tuple(edge for edge in kept if edge in lines),
    )


def _unify(
    shape: Solid | Compound, kept: Iterable[Edge] = ()
) -> ShapeUpgrade_UnifySameDomain:
    """Make faces that lie flush into one, except across the lines to keep."""
    work = ShapeUpgrade_UnifySameDomain(shape.wrapped)
    for edge in kept:
        work.KeepShape(edge.wrapped)
    work.Build()
    return work


def _edges(faces: Iterable[Face]) -> set[Edge]:
    return {edge for face in faces for edge in face.edges()}


def _pass_on[T: (Face, Edge)](
    old: Iterable[tuple[T, list[str]]],
    new: Iterable[T],
    modified: Callable[[TopoDS.TopoDS_Shape], Iterable[TopoDS.TopoDS_Shape]],
    taken: Set[T] = frozenset(),
) -> dict[T, list[str]]:
    """Give each new face or edge the names of the old ones it came from.

    Those that are `taken` only get a name if nothing else can have it.
    """
    result: dict[T, list[str]] = {thing: [] for thing in new}
    for thing, names in old:
        same = [type(thing)(piece) for piece in modified(thing.wrapped)] or [thing]
        there = [piece for piece in same if piece in result]
        for piece in [piece for piece in there if piece not in taken] or there:
            result[piece] += [n for n in names if n not in result[piece]]
    return result


def _shapes(solids: Iterable[NamedSolid]) -> NCollection_List[TopoDS.TopoDS_Shape]:
    shapes = NCollection_List[TopoDS.TopoDS_Shape]()
    for solid in solids:
        shapes.Append(solid.raw.wrapped)
    return shapes


def _face(shape: TopoDS.TopoDS_Shape) -> Face:
    return Face(TopoDS.Face(shape))
