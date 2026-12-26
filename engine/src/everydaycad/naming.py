"""Solids whose faces have names, and the steps that keep those names.

Open CASCADE reports which face each step made or changed. build123d drops part of that,
so the steps here call it directly. See "Lasting names" in `docs/engine-findings.md`.
"""

from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from functools import cached_property
from typing import Literal

from build123d import Compound, Edge, Face, Solid, Vector
from nanocct import TopoDS
from nanocct.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
from nanocct.BRepPrimAPI import BRepPrimAPI_MakePrism
from nanocct.gp import gp_Vec
from nanocct.NCollection import NCollection_List
from nanocct.ShapeUpgrade import ShapeUpgrade_UnifySameDomain


class FaceNameError(ValueError):
    """A name that doesn't fit exactly one face."""


@dataclass(frozen=True)
class NamedSolid:
    """A part. `shape` and `names` are what to show, measure and export.

    The steps work on `raw`, where faces that lie flush are still apart. Otherwise a
    name could end up on the rest of a face after its own piece is cut away.
    """

    raw: Solid | Compound
    """A compound when the part is in separate pieces."""
    raw_names: dict[Face, list[str]]

    @cached_property
    def _merged(self) -> tuple[Solid | Compound, dict[Face, list[str]]]:
        work = ShapeUpgrade_UnifySameDomain(self.raw.wrapped)
        work.Build()
        shape = work.Shape()
        merged = (
            Solid(TopoDS.Solid(shape))
            if isinstance(self.raw, Solid)
            else Compound(TopoDS.Compound(shape))
        )
        names: dict[Face, list[str]] = {face: [] for face in merged.faces()}
        _pass_on(self.raw_names, names, work.History().Modified)
        return merged, names

    @property
    def shape(self) -> Solid | Compound:
        return self._merged[0]

    @property
    def names(self) -> dict[Face, list[str]]:
        """The names of every face. Faces that lie flush are one face with all their
        names, and a face that was split passes its name to every piece."""
        return self._merged[1]


def extrude(
    step: str, face: Face, edges: Mapping[str, Edge], way: Vector, *, reverse: bool
) -> NamedSolid:
    """Push a flat face along `way`.

    "top" is the end on the side the sketch faces, whichever way it was pushed. A side
    is named after its line or circle, such as `plate/l1`.
    """
    prism = BRepPrimAPI_MakePrism(face.wrapped, gp_Vec(way.X, way.Y, way.Z))
    solid = Solid(TopoDS.Solid(prism.Shape()))
    near, far = _face(prism.FirstShape()), _face(prism.LastShape())
    made = {(near if reverse else far): "top", (far if reverse else near): "bottom"}
    for id, edge in edges.items():
        made |= {_face(side): id for side in prism.Generated(edge.wrapped)}
    return NamedSolid(solid, {f: [f"{step}/{made[f]}"] for f in solid.faces()})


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
    names: dict[Face, list[str]] = {face: [] for face in result.faces()}
    for before in (first, *others):
        kept = {
            face: old
            for face, old in before.raw_names.items()
            if not work.IsDeleted(face.wrapped)
        }
        _pass_on(kept, names, work.Modified)

    solids = result.solids()
    if not solids:
        return None
    return NamedSolid(solids[0] if len(solids) == 1 else result, names)


def _pass_on(
    old: Mapping[Face, list[str]],
    new: dict[Face, list[str]],
    modified: Callable[[TopoDS.TopoDS_Shape], Iterable[TopoDS.TopoDS_Shape]],
) -> None:
    """Give each new face the names of the old faces it came from."""
    for face, names in old.items():
        for piece in [_face(piece) for piece in modified(face.wrapped)] or [face]:
            if piece in new:
                new[piece] += [name for name in names if name not in new[piece]]


def _shapes(solids: Iterable[NamedSolid]) -> NCollection_List[TopoDS.TopoDS_Shape]:
    shapes = NCollection_List[TopoDS.TopoDS_Shape]()
    for solid in solids:
        shapes.Append(solid.raw.wrapped)
    return shapes


def _face(shape: TopoDS.TopoDS_Shape) -> Face:
    return Face(TopoDS.Face(shape))


def find_face(name: str, solids: Iterable[NamedSolid]) -> Face:
    """The one face with this name. Never a guess."""
    solids = list(solids)
    if "[" in name:
        raise FaceNameError(
            f'"{name}" can\'t be looked up yet, only names like plate/top.'
        )
    found = [
        face for solid in solids for face, names in solid.names.items() if name in names
    ]
    if len(found) == 1:
        return found[0]
    if found:
        raise FaceNameError(f'"{name}" is now {len(found)} faces. Pick another.')
    step = name.partition("/")[0] + "/"
    every = {n for solid in solids for names in solid.names.values() for n in names}
    others = sorted(n for n in every if n.startswith(step)) or sorted(every)
    hint = f"There is {', '.join(others)}." if others else "Pick another."
    raise FaceNameError(f'There is no face "{name}" at this point. {hint}')
