"""Cuts parts open for a picture. The model itself isn't changed."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from itertools import combinations
from typing import Literal

from build123d import Compound, Edge, Face, GeomType, Plane, Solid
from nanocct import TopoDS
from nanocct.BRepAlgoAPI import BRepAlgoAPI_Common, BRepAlgoAPI_Cut

from everydaycad.overlaps import TOO_SMALL, meet, run

type Axis = Literal["x", "y", "z"]
type Cut = Mapping[Axis, float]

AXES: tuple[Axis, ...] = ("x", "y", "z")


@dataclass(frozen=True)
class Opened:
    """What a picture shows of a part."""

    shape: Solid | Compound
    made: frozenset[Face] = frozenset()
    """The faces that the cut made."""
    level: frozenset[Face] = frozenset()
    """Those, and any that were there already and lie along the cut the same way. The
    part is solid right behind each."""
    split: frozenset[Edge] = frozenset()
    """Edges that only run between two pieces of one face, so they aren't real."""


def cut_away(
    parts: Sequence[Solid | Compound], cut: Cut, toward: Sequence[float]
) -> list[Opened]:
    """What is left of each part.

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
    return [_cut(part, space, cut, toward) for part in parts]


def _cut(
    part: Solid | Compound, space: Solid, cut: Cut, toward: Sequence[float]
) -> Opened:
    work = BRepAlgoAPI_Cut()
    left = run(work, part, space)
    if left is None:
        raise RuntimeError("Open CASCADE couldn't cut the parts open there.")

    came_from = {
        Face(TopoDS.Face(piece)): face
        for face in part.faces()
        for piece in (*work.Modified(face.wrapped), face.wrapped)
    }
    faces = left.faces()
    # Where the cut runs along a face that was there already, it made nothing.
    made = frozenset(face for face in faces if face not in came_from)
    level = {face for face in faces if _is_level(face, cut, toward)}
    # The cut can also touch the side of a hole, which splits what it made along a line.
    sides: dict[int, Face] = {}
    for face in made:
        out = [abs(each) for each in face.normal_at()]
        came_from[face] = sides.setdefault(out.index(max(out)), face)
    beside: dict[Edge, list[Face]] = {}
    for face in faces:
        for edge in set(face.edges()):
            beside.setdefault(edge, []).append(came_from[face])
    split = (e for e, around in beside.items() if len(around) > len(set(around)))
    return Opened(left, made, made | level, frozenset(split))


def _is_level(face: Face, cut: Cut, toward: Sequence[float]) -> bool:
    if face.geom_type != GeomType.PLANE:
        return False
    center, out = tuple(face.center()), tuple(face.normal_at())
    return any(
        abs(center[i] - at) < 1e-6 and out[i] * toward[i] > 0 and abs(out[i]) > 1 - 1e-9
        for i, at in ((AXES.index(axis), at) for axis, at in cut.items())
    )


def find_clashes(parts: Sequence[Opened]) -> list[Face]:
    """Where a face that the cut made in one part lies over another part's."""
    boxes = [[(face, face.bounding_box()) for face in part.level] for part in parts]
    found: list[Face] = []
    for (one, faces), (other, others) in combinations(
        zip(parts, boxes, strict=True), 2
    ):
        for a, box in faces:
            for b, near in others:
                if (a in one.made or b in other.made) and meet(box, near):
                    shared = run(BRepAlgoAPI_Common(), a, b)
                    if shared is None:
                        message = "Open CASCADE couldn't tell what overlaps in the cut."
                        raise RuntimeError(message)
                    found += [f for f in shared.faces() if f.area > TOO_SMALL]
    return found
