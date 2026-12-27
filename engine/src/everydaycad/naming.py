"""Solids whose faces have names, and the steps that keep those names.

Edges that a sketch point made have a name too. `shapes.py` names the other edges, and
the corners, after the faces that meet there.

Open CASCADE reports what each step made or changed. build123d drops part of that,
so the steps here call it directly. See "Lasting names" in `docs/engine-findings.md`.
"""

from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from functools import cached_property
from typing import Literal

from build123d import Compound, Edge, Face, Solid, Vector, Vertex
from nanocct import TopoDS
from nanocct.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
from nanocct.BRepBuilderAPI import BRepBuilderAPI_Copy
from nanocct.BRepPrimAPI import BRepPrimAPI_MakePrism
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

    @cached_property
    def _merged(
        self,
    ) -> tuple[Solid | Compound, dict[Face, list[str]], dict[Edge, list[str]]]:
        # Where round faces just touch, joining faces can break the solid, and also the
        # one it is given. So it gets a copy, and if need be, only edges are joined.
        merged, names, edges = self._merge(faces_too=True)
        if not merged.is_valid:
            merged, names, edges = self._merge(faces_too=False)
        for one in (*names.values(), *edges.values()):
            one.sort(key=self.age)
        return merged, names, edges

    def _merge(
        self, *, faces_too: bool
    ) -> tuple[Solid | Compound, dict[Face, list[str]], dict[Edge, list[str]]]:
        copy = BRepBuilderAPI_Copy(self.raw.wrapped)
        work = ShapeUpgrade_UnifySameDomain(copy.Shape(), True, faces_too, False)
        work.Build()
        shape = work.Shape()
        merged = (
            Solid(TopoDS.Solid(shape))
            if isinstance(self.raw, Solid)
            else Compound(TopoDS.Compound(shape))
        )
        history = work.History()
        old_faces = [
            (_face(copy.ModifiedShape(face.wrapped)), names)
            for face, names in self.raw_names.items()
        ]
        old_edges = [
            (Edge(TopoDS.Edge(copy.ModifiedShape(edge.wrapped))), names)
            for edge, names in self.raw_edges.items()
        ]
        return (
            merged,
            _pass_on(old_faces, merged.faces(), history.Modified),
            _pass_on(old_edges, merged.edges(), history.Modified),
        )

    def age(self, name: str) -> tuple[int, str]:
        """Sorts names by the step that made them. The oldest is the one to go by, as
        later steps can only add names after it."""
        step = name.partition("/")[0]
        return self.steps.index(step) if step in self.steps else -1, name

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
) -> NamedSolid:
    """Push a flat face along `way`.

    "top" is the end on the side the sketch faces, whichever way it was pushed. A side
    is named after its line or circle, such as `plate/l1`, and the edge between two
    sides after their point, such as `plate/p1`.
    """
    prism = BRepPrimAPI_MakePrism(face.wrapped, gp_Vec(way.X, way.Y, way.Z))
    solid = Solid(TopoDS.Solid(prism.Shape()))
    near, far = _face(prism.FirstShape()), _face(prism.LastShape())
    made = {(near if reverse else far): "top", (far if reverse else near): "bottom"}
    for id, edge in edges.items():
        made |= {_face(side): id for side in prism.Generated(edge.wrapped)}
    names = {f: [f"{step}/{made[f]}"] for f in solid.faces()}
    rising = {
        Edge(TopoDS.Edge(edge)): [f"{step}/{id}"]
        for id, point in points.items()
        for edge in prism.Generated(point.wrapped)
    }
    return NamedSolid(solid, names, (step,), rising)


def combine(
    operation: Literal["add", "cut"], first: NamedSolid, others: Sequence[NamedSolid]
) -> NamedSolid | None:
    """Join solids, or cut the others out of the first. None if nothing is left."""
    work = BRepAlgoAPI_Fuse() if operation == "add" else BRepAlgoAPI_Cut()
    work.SetArguments(_shapes([first]))
    work.SetTools(_shapes(others))
    work.Build()
    if not work.IsDone() or work.HasErrors():
        raise RuntimeError("the solids can't be combined")

    result = Compound(TopoDS.Compound(work.Shape()))

    def gone(thing: Face | Edge) -> bool:
        return work.IsDeleted(thing.wrapped)

    every = (first, *others)
    faces = [it for one in every for it in one.raw_names.items() if not gone(it[0])]
    edges = [it for one in every for it in one.raw_edges.items() if not gone(it[0])]
    names = _pass_on(faces, result.faces(), work.Modified)
    edge_names = _pass_on(edges, result.edges(), work.Modified)

    solids = result.solids()
    if not solids:
        return None
    return NamedSolid(
        solids[0] if len(solids) == 1 else result,
        names,
        tuple(dict.fromkeys(step for solid in every for step in solid.steps)),
        {edge: names for edge, names in edge_names.items() if names},
    )


def _pass_on[T: (Face, Edge)](
    old: Iterable[tuple[T, list[str]]],
    new: Iterable[T],
    modified: Callable[[TopoDS.TopoDS_Shape], Iterable[TopoDS.TopoDS_Shape]],
) -> dict[T, list[str]]:
    """Give each new face or edge the names of the old ones it came from."""
    result: dict[T, list[str]] = {thing: [] for thing in new}
    for thing, names in old:
        same = [type(thing)(piece) for piece in modified(thing.wrapped)] or [thing]
        for piece in same:
            if piece in result:
                result[piece] += [n for n in names if n not in result[piece]]
    return result


def _shapes(solids: Iterable[NamedSolid]) -> NCollection_List[TopoDS.TopoDS_Shape]:
    shapes = NCollection_List[TopoDS.TopoDS_Shape]()
    for solid in solids:
        shapes.Append(solid.raw.wrapped)
    return shapes


def _face(shape: TopoDS.TopoDS_Shape) -> Face:
    return Face(TopoDS.Face(shape))
