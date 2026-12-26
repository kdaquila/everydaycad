"""Solids whose faces have names, and the steps that keep those names.

Open CASCADE reports which face each step made or changed. build123d drops part of that,
so the steps here call it directly. See "Lasting names" in `docs/engine-findings.md`.
"""

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Literal

from build123d import Compound, Edge, Face, Solid, Vector
from nanocct import TopoDS
from nanocct.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
from nanocct.BRepPrimAPI import BRepPrimAPI_MakePrism
from nanocct.gp import gp_Vec


class FaceNameError(ValueError):
    """A name that doesn't fit exactly one face."""


@dataclass(frozen=True)
class NamedSolid:
    shape: Solid | Compound
    """A compound when the part is in separate pieces."""
    names: dict[Face, list[str]]
    """The names of every face. Two faces that were joined into one keep both names, and
    a face that was split passes its name to every piece."""

    def faces_called(self, name: str) -> list[Face]:
        return [face for face, names in self.names.items() if name in names]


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
    operation: Literal["add", "cut"], solid: NamedSolid, tool: NamedSolid
) -> NamedSolid | None:
    """Join two solids, or cut the second out of the first. None if nothing is left."""
    kind = BRepAlgoAPI_Fuse if operation == "add" else BRepAlgoAPI_Cut
    work = kind(solid.shape.wrapped, tool.shape.wrapped)
    if not work.IsDone() or work.HasErrors():
        raise RuntimeError("the two solids can't be combined")
    work.SimplifyResult()  # makes one face of two that lie flush

    result = Compound(TopoDS.Compound(work.Shape()))
    names: dict[Face, list[str]] = {face: [] for face in result.faces()}
    for before in (solid, tool):
        for face, old in before.names.items():
            if work.IsDeleted(face.wrapped):
                continue
            pieces = [_face(piece) for piece in work.Modified(face.wrapped)] or [face]
            for piece in pieces:
                if piece in names:
                    names[piece] += [n for n in old if n not in names[piece]]

    solids = result.solids()
    if not solids:
        return None
    return NamedSolid(solids[0] if len(solids) == 1 else result, names)


def _face(shape: TopoDS.TopoDS_Shape) -> Face:
    return Face(TopoDS.Face(shape))


def find_face(name: str, solids: Iterable[NamedSolid]) -> Face:
    """The one face with this name. Never a guess."""
    solids = list(solids)
    if "[" in name:
        raise FaceNameError(
            f'"{name}" can\'t be looked up yet, only names like plate/top.'
        )
    found = [face for solid in solids for face in solid.faces_called(name)]
    if len(found) == 1:
        return found[0]
    if found:
        raise FaceNameError(f'"{name}" is now {len(found)} faces. Pick another.')
    step = name.partition("/")[0] + "/"
    every = {n for solid in solids for names in solid.names.values() for n in names}
    others = sorted(n for n in every if n.startswith(step)) or sorted(every)
    hint = f"There is {', '.join(others)}." if others else "Pick another."
    raise FaceNameError(f'There is no face "{name}" at this point. {hint}')
