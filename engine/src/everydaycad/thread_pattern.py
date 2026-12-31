"""The pattern that shows on a threaded face, where it goes, and how it looks.

It is a picture of one turn of a thread, repeated: a crest, a slanted side, a root, and
the other side. `across` below is where in a turn a place is. The picture says which way
the surface seems to lean there (`thread-normal.png`), and how little light gets to it
(`thread-shade.png`). Both are in `patterns`, and `tools/thread_pictures.py` draws them
from `lean_at` and `light_at`. The page, renders and glTF files use the pictures, and
`picture.py` the same numbers.

Each point of a threaded face gets two more numbers, u and v. u counts the turns of the
thread, so it follows the real pitch, and it grows by one from each crest to the next. v
is square to that, at the same scale. Points without a thread have 0 for both, and u is
never under 1 on a thread, so u says where one is. As in glTF, v grows to the bottom of
the picture if u grows to the right, seen from outside.

A thread can end in the middle of a face. The triangles are cut there.
"""

import math
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from build123d import Face
from nanocct.BRepAdaptor import BRepAdaptor_Surface
from nanocct.gp import gp_Dir
from numpy.typing import NDArray

from everydaycad.meshing import FaceMesh
from everydaycad.threads import Mark, threads_on

type Array = NDArray[np.float64]
type Whole = NDArray[np.int64]

STEEPEST = math.radians(42)
"""How much the sides seem to lean. A real thread has 60 degrees, which looks too rough
on a surface that is flat."""
CREST, ROOT = 0.03, 0.025
"""How much of a turn is flat, on each side of the middle of the crest and the root."""
SOFT = 0.01
"""How much of a turn it takes to get from flat to a side. Any more looks round."""
DARKEST = 0.05
"""How much light gets to the root."""
SMOOTHEST = 0.3
"""The least roughness of a thread. If its sides mirrored the room like a polished rod,
it would look like wire. `threadPictures.ts` has the same number."""


def pictures() -> tuple[bytes, bytes]:
    """The normal map and the shade of one turn, as PNG files."""
    folder = Path(__file__).with_name("patterns")
    normal, shade = (
        folder.joinpath(f"thread-{it}.png").read_bytes() for it in ("normal", "shade")
    )
    return normal, shade


def lean_at(across: Array) -> Array:
    """How far the surface leans there toward where u grows, in radians."""
    far = abs((across + 0.5) % 1 - 0.5)  # from the middle of the crest, up to 0.5
    side = np.sign((across + 0.5) % 1 - 0.5)
    up = np.clip((far - CREST) / SOFT + 0.5, 0, 1)
    down = np.clip((0.5 - ROOT - far) / SOFT + 0.5, 0, 1)
    return STEEPEST * side * np.minimum(up, down)


def light_at(across: Array) -> Array:
    """How much light gets there, from 0 to 1. The sides get a bit less farther down,
    and only a thin line in the root is dark."""
    far = abs((across + 0.5) % 1 - 0.5)
    side = 1 - 0.3 * np.clip((far - CREST) / (0.5 - CREST), 0, 1)
    line = np.clip((0.5 - far - ROOT) / 0.05, 0, 1)
    return DARKEST + (side - DARKEST) * line


@dataclass(frozen=True)
class Pattern:
    """A face with threads, as triangles."""

    values: Array
    """What was given for each point. The points that were there come first."""
    triangles: Whole
    places: Array
    """u and v of each point."""
    marks: list[tuple[Mark, NDArray[np.bool_]]]
    """Each thread, with the points that are on it."""

    @property
    def threaded(self) -> NDArray[np.bool_]:
        """Which of the triangles are on a thread."""
        return self.places[self.triangles[:, 0], 0] > 0


def lay_threads(
    face: Face, mesh: FaceMesh, values: Array, marks: Iterable[Mark]
) -> Pattern | None:
    """Lay the pattern on a face, or None if there is no thread on it. `mesh` is that
    of the face, where it was drawn. `values` has a row for each of its points, of what
    to work out for new points as well, such as where they are."""
    found = threads_on(face, marks)
    if not found or not mesh.made.HasUVNodes():
        return None
    cylinder = BRepAdaptor_Surface(face.wrapped).Cylinder()
    place = cylinder.Position()
    x, y = _way(place.XDirection()), _way(place.YDirection())
    turned = np.array(mesh.made.InternalUVNodes(), dtype=np.float64)[:, 0]
    triangles = mesh.triangles
    width = values.shape[1]
    values = np.column_stack((values, mesh.points, turned))
    # Cut at every end that is in the middle of the face.
    for on in found:
        for end in (on.start, on.end):
            heights = _heights(on.mark, values[:, width:])
            values, triangles = _cut(values, triangles, heights - end)

    places = np.zeros((len(values), 2))
    whose: list[tuple[Mark, Whole]] = []
    for on in found:
        mark = on.mark
        heights = _heights(mark, values[:, width:])
        middles = heights[triangles].mean(axis=1)
        ours = (middles > on.start) & (middles < on.end)
        ours &= places[triangles[:, 0], 0] == 0
        if not ours.any():
            continue
        points = np.unique(triangles[ours])
        if np.isin(points, triangles[~ours]).any():
            # Points that others use as well have to be there twice.
            new = np.arange(len(values), len(values) + len(points))
            values = np.vstack((values, values[points]))
            places = np.vstack((places, np.zeros((len(points), 2))))
            triangles = triangles.copy()
            triangles[ours] = new[np.searchsorted(points, triangles[ours])]
            heights, points = np.append(heights, heights[points]), new
        way, toward = np.array(mark.way), np.array(mark.toward)
        side = np.cross(way, toward)
        start = math.atan2(float(x @ side), float(x @ toward))
        turns = math.copysign(1, float(np.cross(x, y) @ way))
        angles = start + turns * values[points, -1]
        hand = -1 if mark.is_left else 1
        rise = hand * mark.pitch / math.tau  # for each radian
        u = heights[points] / mark.pitch - hand * angles / math.tau
        v = mark.radius * angles + rise * heights[points] / mark.radius
        v *= (-1 if mark.is_hole else 1) / mark.pitch
        # Where it starts to count doesn't show, as long as it is a whole turn further.
        u += 1 - math.floor(float(u.min()) + 1e-9)
        places[points] = np.stack((np.maximum(u, 1), v), axis=1)
        whose.append((mark, points))
    if not whose:
        return None
    # The triangles with a thread come last, so that both kinds can be drawn in one go.
    is_on = places[triangles[:, 0], 0] > 0
    triangles = np.concatenate((triangles[~is_on], triangles[is_on]))
    masks = [(mark, np.isin(np.arange(len(values)), on)) for mark, on in whose]
    return Pattern(values[:, :width], triangles, places, masks)


def uphill(mark: Mark, points: Array) -> Array:
    """The way along the surface that u grows, one long, at points on a thread."""
    way = np.array(mark.way)
    out = points - np.array(mark.at)
    out -= np.outer(out @ way, way)
    out /= np.linalg.norm(out, axis=1, keepdims=True)
    hand = -1 if mark.is_left else 1
    rise = hand * mark.pitch / math.tau / mark.radius
    found = way - rise * np.cross(way, out)
    return found / np.linalg.norm(found, axis=1, keepdims=True)


def _heights(mark: Mark, places: Array) -> Array:
    return (places[:, :3] - mark.at) @ np.array(mark.way)


def _cut(values: Array, triangles: Whole, heights: Array) -> tuple[Array, Whole]:
    """Cut every triangle that goes through 0 of `heights`, which has one per point."""
    near = 1e-6
    sides = np.where(heights > near, 1, np.where(heights < -near, -1, 0))
    of = sides[triangles]
    crosses = (of.max(axis=1) > 0) & (of.min(axis=1) < 0)
    if not crosses.any():
        return values, triangles
    made: dict[tuple[int, int], int] = {}
    new: list[Array] = []

    def between(a: int, b: int) -> int:
        key = (min(a, b), max(a, b))
        if key not in made:
            a, b = key
            share = heights[a] / (heights[a] - heights[b])
            made[key] = len(values) + len(new)
            new.append(values[a] + (values[b] - values[a]) * share)
        return made[key]

    pieces: list[tuple[int, int, int]] = []
    for corners in triangles[crosses].tolist():
        # Around the triangle, with the new points where it is cut.
        around: list[tuple[int, int]] = []
        for a, b in zip(corners, corners[1:] + corners[:1], strict=True):
            around.append((a, int(sides[a])))
            if sides[a] * sides[b] < 0:
                around.append((between(a, b), 0))
        for way in (1, -1):
            piece = [point for point, side in around if side * way >= 0]
            pieces += [
                (piece[0], piece[at], piece[at + 1]) for at in range(1, len(piece) - 1)
            ]
    return (
        np.vstack((values, *new)),
        np.concatenate((triangles[~crosses], np.array(pieces, dtype=np.int64))),
    )


def _way(way: gp_Dir) -> Array:
    return np.array((way.X(), way.Y(), way.Z()))
