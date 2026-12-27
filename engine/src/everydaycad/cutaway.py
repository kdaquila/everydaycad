"""Cuts parts open for a picture. The model itself isn't changed."""

from collections import Counter
from collections.abc import Iterable, Mapping, Sequence
from itertools import combinations
from typing import Literal

from build123d import Compound, Edge, Face, Plane, Solid
from nanocct import TopoDS
from nanocct.BRepAlgoAPI import BRepAlgoAPI_Common, BRepAlgoAPI_Cut
from nanocct.ShapeUpgrade import ShapeUpgrade_UnifySameDomain

from everydaycad.overlaps import TOO_SMALL, meet, run

type Axis = Literal["x", "y", "z"]
type Cut = Mapping[Axis, float]

AXES: tuple[Axis, ...] = ("x", "y", "z")


def cut_away(
    parts: Sequence[Solid | Compound], cut: Cut, toward: Sequence[float]
) -> list[tuple[Solid | Compound, set[Face]]]:
    """What is left of each part, and which of its faces the cut made.

    A cut across x at 10 takes away what is on the viewer's side of x = 10, so that you
    look straight into the part. `toward` points to the viewer. With more than one cut,
    only the corner that is on the viewer's side of all of them goes.
    """
    boxes = [part.bounding_box() for part in parts]
    size = max(max(box.max - box.min) for box in boxes)
    # The space to take away. It reaches past everything, except where it is cut.
    low = [min(tuple(box.min)[i] for box in boxes) - size for i in range(3)]
    high = [max(tuple(box.max)[i] for box in boxes) + size for i in range(3)]
    for axis, at in cut.items():
        if axis not in AXES:
            raise ValueError(f'A cut is across x, y or z, not "{axis}".')
        i = AXES.index(axis)
        first, last = low[i] + size, high[i] - size
        if not first + 1e-6 < at < last - 1e-6:
            reach = f"The parts go from {axis} = {first:g} to {last:g}."
            raise ValueError(f"The cut at {axis} = {at:g} misses. {reach}")
        if abs(toward[i]) < 1e-9:
            others = " or ".join(
                other
                for other, way in zip(AXES, toward, strict=True)
                if abs(way) > 1e-9
            )
            message = f"From this view, a cut across {axis} is only seen from its edge."
            raise ValueError(f"{message} Cut across {others}, or pick another view.")
        (low if toward[i] > 0 else high)[i] = at
    length, width, height = (end - start for start, end in zip(low, high, strict=True))
    corner = Plane((low[0], low[1], low[2]))
    space = Solid.make_box(length, width, height, corner)
    return [_cut(part, space) for part in parts]


def _cut(part: Solid | Compound, space: Solid) -> tuple[Solid | Compound, set[Face]]:
    work = BRepAlgoAPI_Cut()
    left = run(work, part, space)
    if left is None:
        raise RuntimeError("Open CASCADE couldn't cut the parts open there.")

    def pieces(solid: Solid | Compound) -> set[Face]:
        return {
            Face(TopoDS.Face(piece))
            for face in solid.faces()
            for piece in (*work.Modified(face.wrapped), face.wrapped)
        }

    # Where the cut runs along a face that was there already, it made nothing.
    made = (pieces(space) - pieces(part)) & set(left.faces())
    # The cut splits a round face at its seam, where it closes on itself. This joins it
    # again there, and keeps every other line, such as one between two level faces.
    beside = Counter(edge for face in part.faces() for edge in set(face.edges()))
    seams = {
        Edge(TopoDS.Edge(piece))
        for edge, faces in beside.items()
        if faces == 1
        for piece in (*work.Modified(edge.wrapped), edge.wrapped)
    }
    join = ShapeUpgrade_UnifySameDomain(left.wrapped)
    for edge in set(left.edges()) - seams:
        join.KeepShape(edge.wrapped)
    join.Build()
    history = join.History()
    whole = Compound(TopoDS.Compound(join.Shape()))
    joined = {
        Face(TopoDS.Face(piece))
        for face in made
        for piece in (*history.Modified(face.wrapped), face.wrapped)
    }
    return whole, joined & set(whole.faces())


def find_clashes(cut: Iterable[set[Face]]) -> list[Face]:
    """Where the faces that a cut made in one part lie over those in another."""
    boxes = [[(face, face.bounding_box()) for face in made] for made in cut]
    return [
        face
        for one, other in combinations(boxes, 2)
        for a, box in one
        for b, beside in other
        if meet(box, beside)
        for face in (run(BRepAlgoAPI_Common(), a, b) or Compound()).faces()
        if face.area > TOO_SMALL
    ]
