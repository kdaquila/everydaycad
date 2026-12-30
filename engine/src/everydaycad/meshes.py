"""Reads STL and OBJ files, and holds what is in them: a mesh of flat triangles.

There are no exact shapes in such a file, only corners and triangles, so none of the
steps that build solids can use it. `works.json` says what does work.

Keep this free of the CAD libraries. All of it works on whole lists of numbers at once,
as a mesh can have hundreds of thousands of triangles.
"""

import math
import re
from codecs import BOM_UTF8 as BOM
from dataclasses import dataclass, field
from functools import cached_property
from typing import Any

import numpy as np
from numpy.typing import NDArray

from everydaycad.flattening import from_its_sides, longest_first
from everydaycad.imports import NotImported, is_binary
from everydaycad.kept import sha256
from everydaycad.linework import UNITS
from everydaycad.placing import Placing

type Points = NDArray[np.float64]
"""Three numbers for each."""
type Flat = NDArray[Any]
"""Places on a flat face as complex numbers, or something about each."""
type Triangles = NDArray[np.int64]
"""The numbers of three points for each, counterclockwise from outside."""

MOST_TRIANGLES = 1_000_000
FARTHEST = 1e9
"""In the units of the file. Anything farther out is a number that went wrong."""
SHARP = math.radians(30)
"""Triangles that meet at a larger angle than this have an edge between them."""
MOST_BESIDE = 48
"""Triangles at one corner to compare with each other. More than that only happens where
a flat face, a cone or the top of a ball comes together, and there the mean will do."""
MOST_LINES = 100_000
MOST_CORNERS = 5_000
"""Of one face that bends in. Cutting up a larger one takes too long."""
LONGEST = 60
"""Letters in one number."""

HALF = "That {kind} file is broken, or only half there. Export it again."
NOTHING = "There are no triangles in that {kind} file."
ONLY_POINTS = (
    "There are only points in that {kind} file, and no triangles. Make a mesh of them "
    "where they come from, and export that."
)
TOO_LONG = (
    f"That mesh has a face with more than {MOST_CORNERS:,} corners. Export it again "
    "with only triangles."
)
TOO_MANY = (
    f"That mesh has more than {MOST_TRIANGLES:,} triangles. Make it coarser where it "
    "comes from, and export it again."
)


@dataclass(frozen=True, eq=False)
class Mesh:
    """Points and triangles, in mm. Two of these are only the same if they are one."""

    points: Points
    triangles: Triangles

    def __post_init__(self) -> None:
        # Several parts and all later builds can share one.
        self.points.setflags(write=False)
        self.triangles.setflags(write=False)

    @cached_property
    def is_closed(self) -> bool:
        """Whether every side of a triangle has another beside it, running the other
        way."""
        start = self.triangles.ravel()
        end = np.roll(self.triangles, -1, axis=1).ravel()
        size = len(self.points)
        there, back = np.sort(start * size + end), np.sort(end * size + start)
        return bool((there == back).all())

    @cached_property
    def box(self) -> tuple[Points, Points]:
        """The lowest and highest x, y and z."""
        return self.points.min(axis=0), self.points.max(axis=0)

    @property
    def size(self) -> tuple[float, float, float]:
        x, y, z = (self.box[1] - self.box[0]).tolist()
        return x, y, z

    @cached_property
    def volume(self) -> float:
        """Only means something if it is closed."""
        # From near the mesh, as far away most of it would be rounding.
        a, b, c = self._corners(self.box[0])
        return float((a * np.cross(b, c)).sum() / 6)

    @cached_property
    def area(self) -> float:
        return float(np.linalg.norm(self._across, axis=1).sum() / 2)

    @property
    def middle(self) -> tuple[float, float, float]:
        """The middle of the box around it."""
        x, y, z = ((self.box[0] + self.box[1]) / 2).tolist()
        return x, y, z

    def nearest(self, at: tuple[float, float, float]) -> tuple[float, float, float]:
        """The corner of a triangle that is nearest to a place."""
        away = ((self.points - np.array(at)) ** 2).sum(axis=1)
        x, y, z = self.points[int(away.argmin())].tolist()
        return x, y, z

    def moved(self, placing: Placing) -> "Mesh":
        """The same mesh, put somewhere else."""
        if placing.is_drawn:
            return self
        points = self.points @ np.array(placing.matrix).T + placing.moved
        return Mesh(points, self.triangles)

    def _corners(self, seen_from: Points) -> tuple[Points, Points, Points]:
        a, b, c = np.moveaxis((self.points - seen_from)[self.triangles], 1, 0)
        return a, b, c

    @cached_property
    def _across(self) -> Points:
        """Square to each triangle, and twice as long as it is large."""
        a, b, c = self._corners(self.box[0])
        return np.cross(b - a, c - a)

    @cached_property
    def facing(self) -> Points:
        """The way that each triangle faces. All zeros for one without any area."""
        return _ones(self._across)

    @cached_property
    def smooth(self) -> tuple[Points, Points, Triangles]:
        """The same mesh to draw: points, the way the surface faces at each, and the
        triangles. Where it is sharp, there are several points in one place."""
        corners = self.triangles.ravel()
        facing = np.repeat(self.facing, 3, axis=0)
        weighed = facing * self._angles().ravel()[:, None]
        order = np.argsort(corners, kind="stable")
        at = corners[order]
        facing, weighed = facing[order], weighed[order]
        total = weighed.copy()
        counts = np.bincount(at, minlength=len(self.points))[at]
        mixes = counts <= MOST_BESIDE
        for step in range(1, int(counts[mixes].max(initial=1))):
            one = np.flatnonzero((at[:-step] == at[step:]) & mixes[:-step])
            two = one + step
            alike = (facing[one] * facing[two]).sum(axis=1) > math.cos(SHARP)
            one, two = one[alike], two[alike]
            total[one] += weighed[two]
            total[two] += weighed[one]
        if not mixes.all():
            means = np.zeros_like(self.points)
            np.add.at(means, at[~mixes], weighed[~mixes])
            means = _ones(means)[at]
            alike = (facing * means).sum(axis=1) > math.cos(SHARP)
            total = np.where((~mixes & alike)[:, None], means, total)
        normals = _ones(total)
        # One without any area faces nowhere, but glTF wants a way for every point.
        normals[~normals.any(axis=1)] = (0, 0, 1)
        # Corners in one place that face the same way are one point.
        which = np.column_stack((at, np.rint(normals * 1000).astype(np.int64)))
        first, number = _different(which)
        triangles = np.empty(len(corners), np.int64)
        triangles[order] = number
        return self.points[at[first]], normals[first], triangles.reshape(-1, 3)

    @cached_property
    def laid_out(self) -> tuple[Points, Points, Flat, Triangles]:
        """The same as `smooth`, with u and v of each point on a texture before the
        triangles. A point where that jumps, from one side to the next, is there again
        for each."""
        points, normals, triangles = self.smooth
        flat, side = from_its_sides(points[triangles], longest_first(self.size))
        corners = triangles.ravel()
        which = np.column_stack((corners, np.repeat(side, 3)))
        first, number = _different(which)
        at = corners[first]
        flat = flat.reshape(-1, 2)[first]
        return points[at], normals[at], flat, number.reshape(-1, 3)

    def _angles(self) -> Points:
        """Of each triangle at each of its corners."""
        a, b, c = self._corners(self.box[0])
        sides = [_ones(b - a), _ones(c - b), _ones(a - c)]
        cosines = [-(sides[i] * sides[i - 1]).sum(axis=1) for i in range(3)]
        return np.arccos(np.clip(np.column_stack(cosines), -1, 1))

    @cached_property
    def lines(self) -> Points:
        """Where it is sharp or ends: two points for each line. None at all if there
        would be so many that they hide the mesh, as on a rough scan."""
        start = self.triangles.ravel()
        end = np.roll(self.triangles, -1, axis=1).ravel()
        low, high = np.minimum(start, end), np.maximum(start, end)
        order = np.argsort(low * len(self.points) + high, kind="stable")
        key = (low * len(self.points) + high)[order]
        firsts = np.flatnonzero(np.r_[True, key[1:] != key[:-1]])
        counts = np.diff(np.r_[firsts, len(key)])
        facing = self.facing[order // 3]
        is_pair = counts == 2
        pairs = firsts[is_pair]
        flat = (facing[pairs] * facing[pairs + 1]).sum(axis=1) > math.cos(SHARP)
        # A triangle without any area faces nowhere, so it says nothing.
        nowhere = ~facing[pairs].any(axis=1) | ~facing[pairs + 1].any(axis=1)
        shown = np.r_[firsts[~is_pair], pairs[~flat & ~nowhere]]
        if len(shown) > MOST_LINES or 2 * len(shown) > max(len(self.triangles), 2000):
            return np.zeros((0, 2, 3))
        lines = order[np.sort(shown)]
        return self.points[np.column_stack((low[lines], high[lines]))]


def _ones(ways: Points) -> Points:
    """Each as long as 1, or 0 if it has no length."""
    lengths = np.linalg.norm(ways, axis=1, keepdims=True)
    return np.divide(ways, lengths, out=np.zeros_like(ways), where=lengths > 0)


@dataclass(frozen=True, eq=False)
class PartMesh:
    """The mesh that is a part."""

    step: str
    """The one that made it."""
    mesh: Mesh

    @property
    def name(self) -> str:
        """What the app calls all of its surface."""
        return f"{self.step}/mesh"


@dataclass(frozen=True, eq=False)
class MeshContents:
    """What there is in a file."""

    sha256: str
    mesh: Mesh
    """In the units of the file."""
    left_out: bool = False
    """Whether there were lines, points or curves in it too."""
    _scaled: dict[str, Mesh] = field(default_factory=dict, init=False, repr=False)

    def __len__(self) -> int:
        return len(self.mesh.triangles)

    def in_unit(self, unit: str) -> Mesh:
        """The mesh in mm. The same unit always gives the very same one."""
        if unit not in self._scaled:
            if (scale := UNITS[unit]) == 1:
                return self._scaled.setdefault(unit, self.mesh)
            mesh = Mesh(self.mesh.points * scale, self.mesh.triangles)
            return self._scaled.setdefault(unit, mesh)
        return self._scaled[unit]

    def warnings(self) -> list[str]:
        """What someone should know about it, in plain words."""
        said: list[str] = []
        if self.left_out:
            said.append("Lines, loose points and curves in it were left out.")
        if not self.mesh.is_closed:
            said.append("It has gaps, so it has no volume.")
        return said


def read_mesh(name: str, data: bytes) -> MeshContents:
    """All that is in an STL or OBJ file. Raises `NotImported` if it can't be used."""
    kind = name.rpartition(".")[2].upper()
    left_out = False
    digest = sha256(data)
    data = data.removeprefix(BOM)
    try:
        if kind == "STL":
            corners = _stl(data)
            points, triangles = _joined(corners)
        else:
            points, triangles, left_out = _obj(data)
    except (ValueError, IndexError, OverflowError) as error:
        if isinstance(error, NotImported):
            raise
        raise NotImported(HALF.format(kind=kind)) from error
    if len(triangles) > MOST_TRIANGLES:
        raise NotImported(TOO_MANY)
    if len(triangles) and not (np.abs(points) < FARTHEST).all():  # nor if it is NaN
        raise NotImported(HALF.format(kind=kind))
    a, b, c = triangles.T
    triangles = triangles[(a != b) & (b != c) & (c != a)]
    if not len(triangles):
        raise NotImported((ONLY_POINTS if len(points) else NOTHING).format(kind=kind))
    mesh = _tidied(points, triangles)
    if not mesh.facing.any():
        raise NotImported(f"The triangles in that {kind} file have no size.")
    if mesh.is_closed and mesh.volume < 0:  # It is inside out.
        mesh = Mesh(mesh.points, mesh.triangles[:, ::-1])
    return MeshContents(digest, mesh, left_out)


def _tidied(points: Points, triangles: Triangles) -> Mesh:
    """Only the points in use. Triangles that are near each other come after each other,
    so that the app can tell quickly which ones are under the mouse."""
    used, triangles = np.unique(triangles, return_inverse=True)
    points, triangles = points[used], triangles.reshape(-1, 3)
    middles = points[triangles].mean(axis=1)
    low = middles.min(axis=0)
    size = float((middles.max(axis=0) - low).max()) or 1.0
    cells = np.minimum((middles - low) / size * 1024, 1023).astype(np.int64)
    # The digits of x, y and z in turn, which goes from one cell to one nearby.
    along = np.zeros(len(cells), np.int64)
    for bit in range(10):
        for axis in range(3):
            along |= ((cells[:, axis] >> bit) & 1) << (3 * bit + axis)
    return Mesh(points, triangles[np.argsort(along, kind="stable")])


def _different(rows: NDArray[np.int64]) -> tuple[NDArray[np.int64], NDArray[np.int64]]:
    """The first of every kind of row, and which kind each row is."""
    mixed = np.zeros(len(rows), np.uint64)
    for column in rows.T:
        mixed ^= column.astype(np.uint64)
        mixed *= np.uint64(0x9E3779B97F4A7C15)
        mixed ^= mixed >> np.uint64(29)
    _, first, which = np.unique(mixed, return_index=True, return_inverse=True)
    if not (rows[first][which] == rows).all():  # Two kinds got the same number.
        _, first, which = np.unique(
            rows, axis=0, return_index=True, return_inverse=True
        )
    return first, which.ravel()


def _joined(corners: Points) -> tuple[Points, Triangles]:
    """STL gives each triangle its own corners. Those in one place are one point."""
    corners = corners.reshape(-1, 3) + 0.0  # so that -0 is the same as 0
    first, which = _different(corners.view(np.int64))
    return corners[first], which.reshape(-1, 3)


# STL

HEADER = 84  # bytes: 80 for any text, and then how many triangles there are
EACH = 50
TRIANGLE = np.dtype([("facing", "<f4", 3), ("corners", "<f4", (3, 3)), ("more", "<u2")])
VERTEX = re.compile(rb"\bvertex\s+(\S+)\s+(\S+)\s+(\S+)", re.IGNORECASE)
LOOP = re.compile(rb"\bouter\s+loop\b", re.IGNORECASE)


def _stl(data: bytes) -> Points:
    """Three corners for each triangle. The way a triangle faces is in the file too, but
    many programs get that wrong, and the order of the corners says it as well."""
    if is_binary(data):
        count = int.from_bytes(data[80:HEADER], "little")
        if len(data) < HEADER + count * EACH:
            raise ValueError
        if count > MOST_TRIANGLES:
            raise NotImported(TOO_MANY)
        found = np.frombuffer(data, TRIANGLE, count, HEADER)
        return found["corners"].astype(np.float64)
    if not data.lstrip()[:5].lower() == b"solid":
        raise ValueError
    loops = len(LOOP.findall(data))
    if loops > MOST_TRIANGLES:
        raise NotImported(TOO_MANY)
    found = VERTEX.findall(data)
    if len(found) != 3 * loops:
        raise ValueError
    return _numbers([it for each in found for it in each], np.float64)


def _numbers[T: np.generic](texts: list[bytes], kind: type[T]) -> NDArray[T]:
    if max(map(len, texts), default=0) > LONGEST:  # All would take as much room.
        raise ValueError
    return np.array(texts, dtype="S").astype(kind)


# OBJ

CONTINUED = re.compile(rb"\\\r?\n")
POINT = re.compile(rb"^[ \t]*v[ \t]+(\S+)[ \t]+(\S+)[ \t]+([^\s#]+)", re.MULTILINE)
ANY_POINT = re.compile(rb"^[ \t]*v[ \t]", re.MULTILINE)
FACE = re.compile(rb"^[ \t]*f[ \t]+([^\r\n#]*)", re.MULTILINE)
AFTER_SLASH = re.compile(rb"/\S*")
OTHER = re.compile(rb"^[ \t]*(?:l|p|curv|curv2|surf)[ \t]", re.MULTILINE)


def _obj(data: bytes) -> tuple[Points, Triangles, bool]:
    """All objects in it together, and whether something else was in it."""
    data = CONTINUED.sub(b" ", data)
    places: list[bytes] = []
    starts: list[int] = []
    for found in POINT.finditer(data):
        places += found.groups()
        starts.append(found.start())
    if len(places) != 3 * len(ANY_POINT.findall(data)):
        raise ValueError
    points = _numbers(places, np.float64).reshape(-1, 3)

    lines: list[bytes] = []
    line_starts: list[int] = []
    for found in FACE.finditer(data):
        lines.append(found[1])
        line_starts.append(found.start())
    has_more = OTHER.search(data) is not None
    if not lines:
        if not places and not has_more:
            raise NotImported("That isn't an OBJ file, or there is nothing in it.")
        return points, np.zeros((0, 3), np.int64), has_more
    plain = AFTER_SLASH.sub(b"", b"\n".join(lines))
    counts = np.array([len(line.split()) for line in plain.split(b"\n")])
    numbers = _numbers(plain.split(), np.int64)
    if (counts - 2).clip(0).sum() > MOST_TRIANGLES:
        raise NotImported(TOO_MANY)
    if (is_back := numbers < 0).any():  # Those count back from the last point so far.
        so_far = np.searchsorted(np.array(starts), np.array(line_starts))
        numbers = np.where(is_back, np.repeat(so_far, counts) + numbers + 1, numbers)
    if (numbers < 1).any() or (numbers > len(points)).any():
        raise ValueError
    return points, _cut_up(points, numbers - 1, counts), has_more


def _cut_up(
    points: Points, numbers: NDArray[np.int64], counts: NDArray[np.int64]
) -> Triangles:
    """Triangles for faces with any number of corners."""
    starts = np.r_[0, np.cumsum(counts)[:-1]]
    pieces = [np.zeros((0, 3), np.int64)]
    for count in np.unique(counts[counts > 2]).tolist():
        faces = numbers[starts[counts == count][:, None] + np.arange(count)]
        if count == 3:
            pieces.append(faces)
            continue
        places = points[faces]
        ahead = np.roll(places, -1, axis=1) - places
        turns = np.cross(np.roll(ahead, 1, axis=1), ahead)
        middle = places.mean(axis=1, keepdims=True)
        spokes = places - middle
        out = np.cross(spokes, np.roll(spokes, -1, axis=1)).sum(axis=1)
        bends_in = ((turns * out[:, None]).sum(axis=2) < 0).any(axis=1)
        if bends_in.any() and count > MOST_CORNERS:
            raise NotImported(TOO_LONG)
        fan = np.arange(1, count - 1)
        order = np.column_stack((np.zeros_like(fan), fan, fan + 1))
        pieces.append(faces[~bends_in][:, order].reshape(-1, 3))
        pieces += [
            face[np.array(_ears(at, way))]
            for face, at, way in zip(
                faces[bends_in], places[bends_in], out[bends_in], strict=True
            )
        ]
    return np.concatenate(pieces)


def _ears(places: Points, out: Points) -> list[tuple[int, int, int]]:
    """Cuts up one flat outline that also bends in, one corner after the other."""
    drop = int(np.abs(out).argmax())  # Seen along this axis, it is flat.
    x, y = [axis for axis in range(3) if axis != drop]
    if (out[drop] < 0) != (drop == 1):  # So that it still runs the same way around.
        x, y = y, x
    flat = places[:, x] + 1j * places[:, y]

    def turn(a: complex, b: complex, c: complex | Flat) -> float | Flat:
        return ((b - a).conjugate() * (c - a)).imag

    def is_ear(i: int) -> bool:
        p, q, r = (complex(here[(i + step) % len(here)]) for step in (-1, 0, 1))
        if turn(p, q, r) <= 0:
            return False
        inside = (turn(p, q, here) >= 0) & (turn(q, r, here) >= 0)
        inside &= (turn(r, p, here) >= 0) & (here != p) & (here != q) & (here != r)
        return not inside.any()

    left, here = list(range(len(flat))), flat
    found: list[tuple[int, int, int]] = []
    i = 0
    while len(left) > 3:
        # The next one is mostly near the last. An outline that crosses itself can run
        # out of ears. Then any corner has to do.
        around = ((i + step) % len(left) for step in range(len(left)))
        i = next((it for it in around if is_ear(it)), 0)
        found.append((left[i - 1], left[i], left[(i + 1) % len(left)]))
        del left[i]
        here = np.delete(here, i)
    return [*found, (left[0], left[1], left[2])]
