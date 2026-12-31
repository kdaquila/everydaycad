"""Cuts parts open for a picture. The model itself isn't changed."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from itertools import combinations
from typing import Literal

import numpy as np
from build123d import Compound, Edge, Face, GeomType, Plane, Solid, Vector
from nanocct import TopoDS
from nanocct.BRepAlgoAPI import BRepAlgoAPI_Common, BRepAlgoAPI_Cut

from everydaycad.doubting import WrongResult, check
from everydaycad.mesh_picture import OpenedMesh, open_mesh
from everydaycad.meshes import Mesh
from everydaycad.overlaps import TOO_SMALL, meet, run

type Axis = Literal["x", "y", "z"]


@dataclass(frozen=True)
class Along:
    """A cut along any plane, this far from it."""

    plane: Plane
    distance: float = 0


type Cut = Mapping[Axis, float] | Along
type Slice = tuple[Vector, Vector]
"""A point that a cut goes through, and the way to the viewer square to it."""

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
    parts: Sequence[Solid | Compound | Mesh], cut: Cut, toward: Sequence[float]
) -> list[Opened | OpenedMesh]:
    """What is left of each part.

    A cut across x at 10 takes away what is on the viewer's side of x = 10, so that you
    look straight into the part. `toward` points to the viewer. With more than one cut,
    only the corner that is on the viewer's side of all of them goes. A cut along a
    plane takes away what is on the viewer's side of that.
    """
    space, slices = (
        _beside_plane(parts, cut, Vector(*toward))
        if isinstance(cut, Along)
        else _corner(parts, cut, toward)
    )
    plain = [(np.array(tuple(at)), np.array(tuple(way))) for at, way in slices]
    return [
        open_mesh(part, plain) if isinstance(part, Mesh) else _cut(part, space, slices)
        for part in parts
    ]


def _ends(
    parts: Sequence[Solid | Compound | Mesh], plane: Plane | None = None
) -> tuple[list[float], list[float]]:
    """The lowest and highest x, y and z of all of them, seen from a plane if given."""
    ends: list[list[float]] = []
    for part in parts:
        if isinstance(part, Mesh):
            points = part.points
            if plane:
                ways = [tuple(it) for it in (plane.x_dir, plane.y_dir, plane.z_dir)]
                points = (points - tuple(plane.origin)) @ np.array(ways).T
            ends += [points.min(axis=0).tolist(), points.max(axis=0).tolist()]
        else:
            seen = part.moved(plane.location.inverse()) if plane else part
            box = seen.bounding_box()
            ends += [[*box.min], [*box.max]]
    return [min(it) for it in zip(*ends, strict=True)], [
        max(it) for it in zip(*ends, strict=True)
    ]


def _beside_plane(
    parts: Sequence[Solid | Compound | Mesh], cut: Along, toward: Vector
) -> tuple[Solid, list[Slice]]:
    """The space to take away, seen from the viewer, and where that ends."""
    plane = cut.plane
    slope = toward.dot(plane.z_dir)
    if abs(slope) < 1e-9:
        message = "From this view, that cut is only seen from its edge."
        raise ValueError(f"{message} Pick another view.")
    low, high = _ends(parts, plane)
    if not low[2] + 1e-6 < cut.distance < high[2] - 1e-6:
        reach = f"The parts go from {_tidy(low[2])} to {_tidy(high[2])} mm from there."
        raise ValueError(f"The cut at distance {cut.distance:g} mm misses. {reach}")
    size = max(end - start for start, end in zip(low, high, strict=True))
    low, high = [at - size for at in low], [at + size for at in high]
    (low if slope > 0 else high)[2] = cut.distance
    at = plane.origin
    for way, along in zip((plane.x_dir, plane.y_dir, plane.z_dir), low, strict=True):
        at += way * along
    length, width, height = (end - start for start, end in zip(low, high, strict=True))
    space = Solid.make_box(length, width, height, Plane(at, plane.x_dir, plane.z_dir))
    out = plane.z_dir if slope > 0 else -plane.z_dir
    return space, [(plane.origin + plane.z_dir * cut.distance, out)]


def _tidy(value: float) -> str:
    return f"{round(value, 3) + 0:g}"


def _corner(
    parts: Sequence[Solid | Compound | Mesh],
    cut: Mapping[Axis, float],
    toward: Sequence[float],
) -> tuple[Solid, list[Slice]]:
    """The same, for one or more cuts across an axis."""
    slices: list[Slice] = []
    boxes = [_ends([part]) for part in parts]
    size = max(end - start for box in boxes for start, end in zip(*box, strict=True))
    # The space to take away. It reaches past everything, except where it is cut.
    low = [min(box[0][i] for box in boxes) - size for i in range(3)]
    high = [max(box[1][i] for box in boxes) + size for i in range(3)]
    for axis, at in cut.items():
        if axis not in AXES:
            raise ValueError(f'A cut is across x, y or z, not "{axis}".')
        i = AXES.index(axis)
        first, last = low[i] + size, high[i] - size
        if not first + 1e-6 < at < last - 1e-6:
            reach = f"The parts go from {axis} = {first:g} to {last:g} mm."
            raise ValueError(f"The cut at {axis} = {at:g} mm misses. {reach}")
        if abs(toward[i]) < 1e-9:
            others = " or ".join(
                other
                for other, way in zip(AXES, toward, strict=True)
                if abs(way) > 1e-9
            )
            message = f"From this view, a cut across {axis} is only seen from its edge."
            raise ValueError(f"{message} Cut across {others}, or pick another view.")
        (low if toward[i] > 0 else high)[i] = at
        way = [0.0, 0.0, 0.0]
        way[i] = 1 if toward[i] > 0 else -1
        slices.append((Vector(*(at * abs(each) for each in way)), Vector(*way)))
    length, width, height = (end - start for start, end in zip(low, high, strict=True))
    corner = Plane((low[0], low[1], low[2]))
    return Solid.make_box(length, width, height, corner), slices


def _cut(part: Solid | Compound, space: Solid, slices: Sequence[Slice]) -> Opened:
    work = BRepAlgoAPI_Cut()
    left = run(work, part, space)
    if left is None:
        raise RuntimeError("Open CASCADE couldn't cut the parts open there.")
    try:
        check(work, [part], [space])
    except WrongResult as error:
        message = "Open CASCADE can't cut the parts open right there. Move the cut a "
        raise RuntimeError(f"{message}little.") from error

    came_from = {
        Face(TopoDS.Face(piece)): face
        for face in part.faces()
        for piece in (*work.Modified(face.wrapped), face.wrapped)
    }
    faces = left.faces()
    # Where the cut runs along a face that was there already, it made nothing.
    made = frozenset(face for face in faces if face not in came_from)
    level = {face for face in faces if _is_level(face, slices)}
    # The cut can also touch the side of a hole, which splits what it made along a line.
    sides: dict[int, Face] = {}
    for face in made:
        normal = face.normal_at()
        out = [abs(normal.dot(way)) for _, way in slices]
        came_from[face] = sides.setdefault(out.index(max(out)), face)
    beside: dict[Edge, list[Face]] = {}
    for face in faces:
        for edge in set(face.edges()):
            beside.setdefault(edge, []).append(came_from[face])
    split = (e for e, around in beside.items() if len(around) > len(set(around)))
    return Opened(left, made, made | level, frozenset(split))


def _is_level(face: Face, slices: Sequence[Slice]) -> bool:
    if face.geom_type != GeomType.PLANE:
        return False
    center, out = face.center(), face.normal_at()
    return any(
        abs((center - at).dot(way)) < 1e-6 and out.dot(way) > 1 - 1e-9
        for at, way in slices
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
