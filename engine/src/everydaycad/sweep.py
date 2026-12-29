"""Moves a flat face along a path, and names what that makes.

A path is lines and curves, one after another, or a helix. Open CASCADE makes the sides.
It can make a broken solid here and call it valid, so what it is given, and what comes
of it, is checked: see "Sweeps" in `docs/engine-findings.md`.

Each piece of a path has an id. A side is named after its line in the sketch and that
piece, such as `pipe/l1(s2)`, and a side that goes round a turn after both pieces, such
as `pipe/l1(s1-s2)`. Along a helix it is only `coil/l1`, for every quarter turn of it.
`start` is the end at the sketch, and `end` the other one. A closed path has neither.

This knows nothing of files. From code, `lay_path` puts pieces in order, and `along`
sweeps along them. `around` does it along a `Helix`.
"""

import cmath
import math
from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass, replace
from functools import cached_property
from itertools import combinations, pairwise
from typing import NoReturn

import numpy as np
from build123d import Axis, Edge, Face, Plane, Shape, Solid, Vector, Wire
from nanocct import TopoDS
from nanocct.BRep import BRep_Builder, BRep_Tool
from nanocct.BRepAlgoAPI import BRepAlgoAPI_Check
from nanocct.BRepBuilderAPI import (
    BRepBuilderAPI_MakeEdge,
    BRepBuilderAPI_MakeFace,
    BRepBuilderAPI_MakeVertex,
    BRepBuilderAPI_MakeWire,
    BRepBuilderAPI_TransitionMode,
)
from nanocct.BRepLib import BRepLib
from nanocct.BRepOffsetAPI import BRepOffsetAPI_MakePipeShell
from nanocct.GCPnts import GCPnts_AbscissaPoint
from nanocct.Geom import (
    Geom_Curve,
    Geom_CylindricalSurface,
    Geom_Line,
    Geom_RectangularTrimmedSurface,
    Geom_Surface,
    Geom_SurfaceOfRevolution,
    Geom_TrimmedCurve,
)
from nanocct.Geom2d import Geom2d_Line
from nanocct.GeomAbs import GeomAbs_CurveType
from nanocct.GeomAdaptor import GeomAdaptor_Curve
from nanocct.gp import gp_Ax1, gp_Ax3, gp_Dir, gp_Dir2d, gp_Pnt, gp_Pnt2d, gp_Vec
from nanocct.TopAbs import TopAbs_ShapeEnum
from nanocct.TopExp import TopExp_Explorer
from nanocct.TopLoc import TopLoc_Location

from everydaycad.areas import Outline, Region
from everydaycad.faces import FlatFace, curve_in_space
from everydaycad.flat import TOUCH, Flat, Round, dot
from everydaycad.format import tagged
from everydaycad.measure import location_of, volume
from everydaycad.naming import NamedSolid, as_face
from everydaycad.placing import Placing
from everydaycad.revolve import FlatAxis, crosses, crossings, distances

NEAR = 1e-4  # mm. Two pieces of a path meet if their ends are this near.
SQUARE = 0.01  # degrees. How far off square a path can leave the outline.
SMOOTH = 0.05  # degrees. A turn below this is none.
# Open CASCADE makes no corner below 0.573 degrees, and gets a bit thinner after it.
LEAST_TURN = 0.6
CLEAR = 1e-3  # mm. What has to be left on the inside of a bend, and between turns.
EXACT = 1e-7  # mm, what Open CASCADE takes to be the same place
PRECISE = 1e-5  # mm. How far a side along a curve or a helix may be off.
SEGMENTS = 10_000  # how many pieces a curved side can have
MOST_TURNS = 200  # of a helix
QUARTERS = 4  # how many pieces one turn of a helix is made in

type Array = np.ndarray[tuple[int], np.dtype[np.float64]]
"""x, y and z."""


class NotSwept(ValueError):
    """Why this can't be swept, in plain words."""

    def __init__(self, why: str, piece: str = "") -> None:
        super().__init__(why)
        self.piece = piece
        """The id of the piece of the path that this is about, if it is about one."""


@dataclass(frozen=True)
class Piece:
    """One line or curve of a path."""

    id: str
    called: str
    """What a message calls it, such as `route/l1`."""
    curve: Geom_Curve
    t0: float
    t1: float
    """Where on the curve it starts and ends. This is always more than `t0`."""

    @staticmethod
    def of_shape(id: str, called: str, shape: Flat, plane: Plane) -> "Piece":
        curve, along = curve_in_space(shape, plane)
        return Piece(id, called, curve, along(0), along(1))

    @staticmethod
    def of_edge(id: str, called: str, edge: Edge) -> "Piece":
        return Piece(id, called, *BRep_Tool.Curve_s(edge.wrapped))

    def moved(self, placing: Placing) -> "Piece":
        """The same one, where a part is that it is on."""
        if placing.is_drawn:
            return self
        curve = self.curve.Transformed(location_of(placing).Transformation())
        assert isinstance(curve, Geom_Curve)
        return Piece(self.id, self.called, curve, self.t0, self.t1)

    @cached_property
    def _adaptor(self) -> GeomAdaptor_Curve:
        return GeomAdaptor_Curve(self.curve, self.t0, self.t1)

    @cached_property
    def is_straight(self) -> bool:
        return self._adaptor.GetType() == GeomAbs_CurveType.GeomAbs_Line

    @cached_property
    def is_round(self) -> bool:
        return self._adaptor.GetType() == GeomAbs_CurveType.GeomAbs_Circle

    @cached_property
    def length(self) -> float:
        if self.is_straight:
            return self.t1 - self.t0
        return GCPnts_AbscissaPoint.Length_s(self._adaptor, self.t0, self.t1, 1e-9)

    def at(self, t: float) -> Array:
        return _array(self.curve.EvalD0(t))

    def look(self, t: float) -> "_Look":
        """Where it is, and which way it goes and bends."""
        at, way, bend = gp_Pnt(), gp_Vec(), gp_Vec()
        self.curve.D2(t, at, way, bend)
        slope, more = _array(way), _array(bend)
        speed = float(np.linalg.norm(slope))
        if speed < 1e-9:
            message = f'"{self.called}" has no handle at one of its ends, so it bends '
            message += "too sharply there for a sweep. Give it a handle."
            raise NotSwept(message, self.id)
        ahead = slope / speed
        return _Look(_array(at), ahead, (more - ahead * (more @ ahead)) / speed**2)

    @cached_property
    def looks(self) -> list["_Look"]:
        """Close together, from its start to its end."""
        count = 1
        if self.is_round:
            count = math.ceil((self.t1 - self.t0) / math.radians(5))
        elif not self.is_straight:
            count = 256
        places = np.linspace(self.t0, self.t1, count + 1).tolist()
        return [self.look(t) for t in places]

    @cached_property
    def is_flat(self) -> bool:
        """Whether it lies in one plane."""
        if self.is_straight or self.is_round:
            return True
        ways = np.array([look.ahead for look in self.looks])
        return float(np.linalg.svd(ways, compute_uv=False)[2]) < 1e-6

    def reversed(self) -> "Piece":
        ends = (self.curve.ReversedParameter(t) for t in (self.t1, self.t0))
        t0, t1 = ends
        return replace(self, curve=self.curve.Reversed(), t0=t0, t1=t1)

    def part(self, t0: float, t1: float) -> "Piece":
        return replace(self, t0=t0, t1=t1)


@dataclass(frozen=True)
class _Look:
    at: Array
    ahead: Array
    """1 long."""
    bend: Array
    """Which way it bends. The length of this is 1 for the radius there."""


@dataclass(frozen=True)
class Turn:
    """Where a path turns sharply, from one piece to the next."""

    pieces: tuple[Piece, Piece]
    angle: float
    """In radians."""
    inside: complex
    """The way to the inside of the turn, in the outline. It is 1 long."""


@dataclass(frozen=True)
class Path:
    """Pieces in order, ready for an outline."""

    pieces: list[Piece]
    is_closed: bool
    plane: Plane
    """Where the outline has to be. On a closed path this isn't always the plane of its
    sketch, as it is moved along the path to where there is most room."""
    turns: list[Turn]
    """One for the end of each piece that turns sharply into the next."""
    bends: list[tuple[Piece, float, complex]]
    """Bends all along it: the piece, how much of its length this one is for, and which
    way it bends as seen in the outline, with 1 for the radius as the length."""
    start: complex
    """Where it starts, in the plane of the outline."""

    @property
    def length(self) -> float:
        return sum(piece.length for piece in self.pieces)


def _array(it: gp_Pnt | gp_Vec | gp_Dir | Vector) -> Array:
    if isinstance(it, Vector):
        return np.array([it.X, it.Y, it.Z])
    return np.array([it.X(), it.Y(), it.Z()])


def _angle(a: Array, b: Array) -> float:
    """Between two directions. This is exact for tiny ones too."""
    return math.atan2(float(np.linalg.norm(np.cross(a, b))), float(a @ b))


# Putting a path in order


def lay_path(pieces: Sequence[Piece], plane: Plane, middle: complex) -> Path:
    """Put pieces in order, from the end that is in the plane of the outline. `middle`
    is the middle of the outline, which says which end that is if both are."""
    chain, is_closed = in_chain(pieces)
    at = _array(plane.origin + plane.x_dir * middle.real + plane.y_dir * middle.imag)
    if is_closed:
        return _lay_closed(chain, plane, at)
    facing = _array(plane.z_dir)
    ends = [chain, _backward(chain)]
    here = [it for it in ends if abs(_height(it[0].at(it[0].t0), plane)) <= NEAR]
    if not here:
        message = "The path has to start in the plane of the outline's sketch. Put "
        _refuse(message + "that sketch at one end of the path, square to it.")
    off = [_off_square(it[0].look(it[0].t0).ahead, facing) for it in here]
    square = [it for it, angle in zip(here, off, strict=True) if angle <= SQUARE]
    if not square:
        _refuse_leaning(min(off), here[0][0])
    chain = _nearest([(it, it[0].at(it[0].t0)) for it in square], at)
    return _look_along(chain, plane, is_closed=False)


class Broken(NotSwept):
    """Open CASCADE made something broken. It may do better with other seams."""


def _refuse(why: str, piece: Piece | None = None) -> NoReturn:
    raise NotSwept(why, piece.id if piece else "")


def _refuse_leaning(off: float, piece: Piece) -> NoReturn:
    message = "The path has to leave the outline's sketch straight, and "
    message += f'"{piece.called}" is {off:.3g} degrees off. Put that sketch on a plane '
    _refuse(message + "square to the path.", piece)


def _off_square(ahead: Array, facing: Array) -> float:
    angle = math.degrees(_angle(ahead, facing))
    return min(angle, 180 - angle)


def _height(at: Array, plane: Plane) -> float:
    return float((at - _array(plane.origin)) @ _array(plane.z_dir))


def _nearest[T](options: Sequence[tuple[T, Array]], at: Array) -> T:
    far = sorted(
        ((float(np.linalg.norm(place - at)), it) for it, place in options),
        key=lambda it: it[0],
    )
    if len(far) > 1 and far[1][0] - far[0][0] <= NEAR:
        message = "The path goes through the plane of the outline in two places that "
        message += "are as far from it, so it isn't clear where to start. Move the "
        _refuse(message + "outline closer to one of them.")
    return far[0][1]


def _halved(piece: Piece) -> list[Piece]:
    """Open CASCADE fails with a curve that goes back exactly the way it came, as over
    the top of a handle. In two halves it doesn't."""
    if piece.is_straight or piece.is_round:
        return [piece]
    start, end = (piece.look(t).ahead for t in (piece.t0, piece.t1))
    if math.degrees(_angle(start, -end)) > SMOOTH:
        return [piece]
    half = (piece.t0 + piece.t1) / 2
    return [piece.part(piece.t0, half), piece.part(half, piece.t1)]


def _backward(chain: Sequence[Piece]) -> list[Piece]:
    return [piece.reversed() for piece in reversed(chain)]


def in_chain(pieces: Sequence[Piece]) -> tuple[list[Piece], bool]:
    """The pieces one after another, all going the same way, and whether they close."""
    if not pieces:
        _refuse("The path is empty. Pick a line or an edge to go along.")
    spots: list[Array] = []

    def spot(at: Array) -> int:
        for index, other in enumerate(spots):
            if np.linalg.norm(at - other) <= NEAR:
                return index
        spots.append(at)
        return len(spots) - 1

    ends = [(spot(it.at(it.t0)), spot(it.at(it.t1))) for it in pieces]
    if len(pieces) == 1:
        return [*pieces], ends[0][0] == ends[0][1]
    meeting: dict[int, list[int]] = {}
    for index, (a, b) in enumerate(ends):
        if a == b:
            message = f'"{pieces[index].called}" is closed, so nothing else can be in '
            _refuse(message + "the path with it.", pieces[index])
        meeting.setdefault(a, []).append(index)
        meeting.setdefault(b, []).append(index)
    for there in meeting.values():
        if len(there) > 2:
            names = ", ".join(f'"{pieces[it].called}"' for it in there)
            message = f"The path splits where {names} meet. Leave one of them out."
            _refuse(message, pieces[there[-1]])
    loose = [index for index, there in meeting.items() if len(there) == 1]
    # From the first one that was picked, so that the order is always the same.
    here = min(loose, key=lambda it: meeting[it][0]) if loose else ends[0][0]
    left, chain = set(range(len(pieces))), list[Piece]()
    while there := [it for it in meeting[here] if it in left]:
        index = there[0]
        left.remove(index)
        a, b = ends[index]
        chain.append(pieces[index] if a == here else pieces[index].reversed())
        here = b if a == here else a
    if left:
        piece = pieces[min(left)]
        message = f'"{piece.called}" doesn\'t join up with the rest of the path. All '
        _refuse(message + "of its pieces have to meet, end to end.", piece)
    return chain, not loose


def _lay_closed(chain: list[Piece], plane: Plane, at: Array) -> Path:
    """A closed path starts wherever it goes through the plane, square to it."""
    facing = _array(plane.z_dir)
    found: list[tuple[tuple[int, float], Array]] = []
    least: tuple[float, Piece] | None = None
    for index, piece in enumerate(chain):
        for t in _through(piece, plane):
            look = piece.look(t)
            off = _off_square(look.ahead, facing)
            if least is None or off < least[0]:
                least = off, piece
            same = any(np.linalg.norm(look.at - it) <= NEAR for _, it in found)
            if off <= SQUARE and not same:
                found.append(((index, t), look.at))
    if least is None:
        message = "The path doesn't go through the plane of the outline's sketch. Put "
        _refuse(message + "that sketch somewhere on the path, square to it.")
    if not found:
        _refuse_leaning(*least)
    index, t = _nearest(found, at)
    piece = chain[index]
    if piece.look(t).ahead @ facing < 0:
        chain = _backward(chain)
        index = len(chain) - 1 - index
        t = piece.curve.ReversedParameter(t)
        piece = chain[index]
    if len(chain) == 1 and piece.curve.IsPeriodic():
        whole = piece.part(t, t + piece.t1 - piece.t0)
        return _look_along([whole], plane, is_closed=True)
    # Open CASCADE needs room beside where it starts, so the outline goes along to the
    # middle of the longest piece. From the middle of an arc it often fails.
    chain = [*chain[index:], *chain[:index]]
    room = max(
        range(len(chain)), key=lambda it: (chain[it].is_straight, chain[it].length)
    )
    longest = chain[room]
    halfway = (longest.t0 + longest.t1) / 2
    # First along its own piece, as it can be at either end of that.
    own = (piece.t0 + piece.t1) / 2
    if t < own - 1e-12:
        plane = _at_end([piece.part(t, own)], plane)
    elif t > own + 1e-12:
        plane = _at_end([piece.part(own, t).reversed()], plane)
    if room:
        first, last = piece.part(own, piece.t1), longest.part(longest.t0, halfway)
        plane = _at_end([first, *chain[1:room], last], plane)
    split = [
        longest.part(halfway, longest.t1),
        *chain[room + 1 :],
        *chain[:room],
        longest.part(longest.t0, halfway),
    ]
    return _look_along(split, plane, is_closed=True)


def _through(piece: Piece, plane: Plane) -> Iterator[float]:
    """Where a piece meets a plane, its ends included."""
    count = len(piece.looks) - 1
    places = np.linspace(piece.t0, piece.t1, count + 1).tolist()
    heights = [_height(look.at, plane) for look in piece.looks]
    for index in (0, count):
        if abs(heights[index]) <= NEAR:
            yield places[index]
    for (low, high), (a, b) in zip(pairwise(places), pairwise(heights), strict=True):
        if (a > 0) == (b > 0):
            continue
        for _ in range(60):
            half = (low + high) / 2
            if (_height(piece.at(half), plane) > 0) == (a > 0):
                low = half
            else:
                high = half
        yield (low + high) / 2


@dataclass
class _Carried:
    """The x of the outline, carried along a path without turning around it."""

    x: Array

    def along(self, one: _Look, other: _Look) -> None:
        # Two reflections, which is exact on lines and circles, and very near on others.
        gap = other.at - one.at
        x, ahead = self.x, one.ahead
        size = float(gap @ gap)
        if size > 0:
            x = x - gap * (2 * float(gap @ x) / size)
            ahead = ahead - gap * (2 * float(gap @ ahead) / size)
        rest = other.ahead - ahead
        size = float(rest @ rest)
        if size > 1e-30:
            x = x - rest * (2 * float(rest @ x) / size)
        self.x = x

    def round(self, one: Array, other: Array) -> None:
        """At a sharp turn."""
        around = np.cross(one, other)
        size = float(np.linalg.norm(around))
        if size < 1e-15:
            return
        around = around / size
        angle = _angle(one, other)
        x = self.x
        self.x = (
            x * math.cos(angle)
            + np.cross(around, x) * math.sin(angle)
            + around * (float(around @ x) * (1 - math.cos(angle)))
        )

    def seen(self, way: Array, ahead: Array, side: float) -> complex:
        """A way in space, as seen in the outline. `side` is 1 if the path leaves on the
        side that the sketch faces, and -1 if not."""
        return complex(float(way @ self.x), float(way @ np.cross(ahead, self.x)) * side)


def _side(chain: Sequence[Piece], plane: Plane) -> float:
    return 1.0 if chain[0].looks[0].ahead @ _array(plane.z_dir) > 0 else -1.0


def _at_end(chain: list[Piece], plane: Plane) -> Plane:
    """The plane of the outline, once it went along these."""
    carried = _carry(chain, plane)
    first, last = chain[0].looks[0], chain[-1].looks[-1]
    x = Vector(*carried.x)
    out = Vector(*(last.ahead * _side(chain, plane)))
    # The plane's 0, 0 goes along, at the same place beside the path.
    away = plane.origin - Vector(*first.at)
    y = out.cross(x)
    origin = Vector(*last.at) + x * away.dot(plane.x_dir) + y * away.dot(plane.y_dir)
    return Plane(origin, x, out)


def _carry(chain: Sequence[Piece], plane: Plane) -> _Carried:
    carried = _Carried(_array(plane.x_dir))
    before: _Look | None = None
    for piece in chain:
        if before is not None:
            carried.round(before.ahead, piece.looks[0].ahead)
        for one, other in pairwise(piece.looks):
            carried.along(one, other)
        before = piece.looks[-1]
    return carried


def _look_along(chain: list[Piece], plane: Plane, is_closed: bool) -> Path:
    """Find each turn and bend, as seen from the outline that goes along."""
    chain = [half for piece in chain for half in _halved(piece)]
    side = _side(chain, plane)
    first = chain[0].looks[0]
    carried = _Carried(_array(plane.x_dir))
    turns: list[Turn] = []
    bends: list[tuple[Piece, float, complex]] = []
    for index, piece in enumerate(chain):
        looks = piece.looks
        if not piece.is_straight:
            step = piece.length / (len(looks) - 1)
            seen = [carried.seen(looks[0].bend, looks[0].ahead, side)]
            for one, other in pairwise(looks):
                carried.along(one, other)
                seen.append(carried.seen(other.bend, other.ahead, side))
            speeds = _speeds(piece)
            weights = [step] * len(seen) if speeds is None else speeds
            weights = [weights[0] / 2, *weights[1:-1], weights[-1] / 2]
            bends += [
                (piece, weight, bend)
                for weight, bend in zip(weights, seen, strict=True)
            ]
        if index == len(chain) - 1:
            break  # A closed path starts and ends in the middle of a piece.
        ahead, onward = looks[-1].ahead, chain[index + 1].looks[0].ahead
        angle = _angle(ahead, onward)
        degrees = math.degrees(angle)
        if degrees > SMOOTH:
            names = f'"{piece.called}" and "{chain[index + 1].called}"'
            if degrees < LEAST_TURN:
                message = f"The path turns by only {degrees:.2g} degrees between "
                message += f"{names}. Make that smooth, or turn it by more."
                _refuse(message, chain[index + 1])
            if degrees > 179:
                message = f"The path folds back on itself between {names}."
                _refuse(message, chain[index + 1])
            inward = onward - ahead * float(onward @ ahead)
            inward = inward / np.linalg.norm(inward)
            inside = carried.seen(inward, ahead, side)
            turns.append(Turn((piece, chain[index + 1]), angle, inside))
        carried.round(ahead, onward)
    if is_closed:
        last = chain[-1].looks[-1].ahead
        twist = math.degrees(_angle(carried.x, _array(plane.x_dir)))
        if twist > SQUARE or _off_square(last, first.ahead) > SMOOTH:
            message = "This closed path isn't flat, so the outline comes back turned "
            message += f"by {twist:.3g} degrees and doesn't meet its start. Leave a "
            _refuse(message + "piece out of the path, or make it flat.")
    away = first.at - _array(plane.origin)
    start = complex(
        float(away @ _array(plane.x_dir)), float(away @ _array(plane.y_dir))
    )
    return Path(chain, is_closed, plane, turns, bends, start)


def _speeds(piece: Piece) -> list[float] | None:
    """How much of its length goes with each look. None if it is the same for all."""
    if piece.is_round:
        return None
    count = len(piece.looks) - 1
    step = (piece.t1 - piece.t0) / count
    at, way = gp_Pnt(), gp_Vec()
    found: list[float] = []
    for t in np.linspace(piece.t0, piece.t1, count + 1).tolist():
        piece.curve.D1(t, at, way)
        found.append(way.Magnitude() * step)
    return found


@dataclass(frozen=True)
class Seams:
    """A `Border` that makes whole circles start on the inside of the turns. A side that
    goes round a turn would be cut in two by the seam that starts there, and nothing
    could tell the two apart."""

    region: Region
    path: Path
    is_rounded: bool = False
    place: int = 0
    """Which place to take, from the best on. A circle around the path can come out
    broken with its seam in one of them, and right in another that is as good."""

    @cached_property
    def _way(self) -> complex:
        """What is on the inside of every turn, or of as many as possible."""
        insides = [turn.inside for turn in self.path.turns]
        ways = [*insides, *(it * 1j for it in insides), *(it * -1j for it in insides)]
        ways += [
            it / abs(it) for a in insides for b in insides if abs(it := a + b) > 0.1
        ]

        def worst(way: complex) -> tuple[int, float]:
            sides = [dot(way, it) for it in insides]
            return sum(it > -1e-9 for it in sides), min(sides)

        best = sorted(ways, key=worst, reverse=True)
        return best[self.place % len(best)] if best else 1

    @cached_property
    def _moved(self) -> dict[complex, complex]:
        """Where each of those circles started, and where it starts now."""
        return {
            run.shape.at(0): run.shape.center + self._way * run.shape.radius
            for outline in (self.region.outside, *self.region.holes)
            for run in outline
            if isinstance(run.shape, Round) and _is_whole(run.shape, run.t0, run.t1)
        }

    def settle(self, place: complex) -> complex:
        return next(
            (new for old, new in self._moved.items() if abs(old - place) <= TOUCH),
            place,
        )

    def fit(self, shape: Flat, t0: float, t1: float) -> tuple[Flat, float, float]:
        if isinstance(shape, Round) and _is_whole(shape, t0, t1):
            shape = replace(shape, angle=cmath.phase(self._way) % math.tau)
        return shape, t0, t1

    def cuts(self, shape: Flat, t0: float, t1: float) -> list[float]:
        """Where a rounded turn goes round something. Open CASCADE can make a broken
        solid if it has to cut a side there itself."""
        if not self.is_rounded:
            return []
        found: list[float] = []
        for turn in self.path.turns:
            if isinstance(shape, Round) and _is_whole(shape, t0, t1):
                off = dot(shape.center - self.path.start, turn.inside)
                if abs(off) <= CLEAR:  # It makes a piece of a sphere, and all is well.
                    continue
            line = FlatAxis(self.path.start, turn.inside * 1j)
            places = crossings(shape, t0, t1, line)
            found += places
            # And it can't have a piece with both of its ends there.
            found += [(a + b) / 2 for a, b in pairwise(places)]
        apart: list[float] = []
        for t in sorted(found):
            at = shape.at(t)
            if all(abs(at - shape.at(end)) > CLEAR for end in (t0, t1, *apart[-1:])):
                apart.append(t)
        return apart

    def wants_spline(self, shape: Round, t0: float, t1: float) -> bool:
        return False


def _is_whole(shape: Round, t0: float, t1: float) -> bool:
    return shape.is_whole and t0 == 0 and t1 == 1


# What Open CASCADE wouldn't say


def _reach(region: Region, start: complex, way: complex) -> float:
    """How far an outline goes this way from where the path is. `way` is 1 long."""
    line = FlatAxis(start, way * -1j)  # What is ahead is on the left of this.
    return max(
        off
        for run in region.outside
        for off in distances(run.shape, min(run.t0, run.t1), max(run.t0, run.t1), line)
    )


def _say_beside(region: Region, start: complex, way: complex) -> str:
    """What else is good to know if it goes far to the inside of a turn: that all of it
    is on that side. It can be from the end of the path that nobody thought of."""
    gap = -_reach(region, start, -way)
    if gap < CLEAR:
        return ""
    return f" The outline is {gap:.4g} mm beside the start of the path."


def _check_bends(path: Path, region: Region) -> None:
    """On the inside of a bend, the outline has to stay clear of what it turns
    around."""
    tightest: dict[tuple[str, float], tuple[float, Piece, complex]] = {}
    for piece, _, bend in path.bends:
        size = abs(bend)
        if size < 1e-9:
            continue
        key = piece.id, round(math.atan2(bend.imag, bend.real), 3)
        if key not in tightest or tightest[key][0] < size:
            tightest[key] = size, piece, bend / size
    for size, piece, way in tightest.values():
        reach = _reach(region, path.start, way)
        if reach > 1 / size - CLEAR:
            message = f'"{piece.called}" bends too tightly for this outline. Its '
            message += f"radius gets down to {1 / size:.4g} mm, and the outline goes "
            message += f"{reach:.4g} mm to the inside. Make the bend wider, or the "
            message += "outline smaller."
            _refuse(message + _say_beside(region, path.start, way), piece)


def _check_turns(path: Path, region: Region, *, is_rounded: bool) -> None:
    """A piece between two sharp turns has to be longer than what they take off it."""
    before: dict[int, complex] = {}
    after: dict[int, complex] = {}
    numbers = {id(piece): number for number, piece in enumerate(path.pieces)}
    for turn in path.turns:
        one, other = turn.pieces
        if not is_rounded and not (one.is_straight and other.is_straight):
            curved = other if one.is_straight else one
            message = "A sharp turn beside a curve can't be cut at an angle. Choose "
            message += "rounded turns, or let the path run smoothly into "
            _refuse(f'{message}"{curved.called}".', curved)
        off = turn.inside * math.tan(turn.angle / 2)
        after[numbers[id(one)]] = off
        before[numbers[id(other)]] = off
    last = len(path.pieces) - 1
    for number, piece in enumerate(path.pieces):
        length, a, b = piece.length, before.get(number, 0j), after.get(number, 0j)
        if path.is_closed and last > 0 and number in {0, last}:
            if number == last:
                continue  # It is the other half of the first one.
            length, a = length + path.pieces[last].length, before.get(last, 0j)
        ways = [a + b, a, b] if is_rounded else [a + b]
        if not piece.is_straight or not any(abs(way) > 1e-12 for way in ways):
            continue
        lost, way = max(
            (
                (_reach(region, path.start, way / abs(way)) * abs(way), way / abs(way))
                for way in ways
                if abs(way) > 1e-12
            ),
            key=lambda it: it[0],
        )
        if lost > length - CLEAR:
            message = f'"{piece.called}" is too short for the sharp turns beside it. '
            message += f"It is {length:.4g} mm long, and they take {lost:.4g} mm off "
            message += "its inside. Make it longer, or the outline smaller."
            _refuse(message + _say_beside(region, path.start, way), piece)


def _points(outline: Outline) -> list[complex]:
    """Close together, and the first one isn't there again at the end."""
    points: list[complex] = []
    for run in outline:
        ts = np.linspace(run.t0, run.t1, 129).tolist()
        some = [run.shape.at(t) for t in (ts[::-1] if run.is_backward else ts)]
        points += some[:-1]
    return points


def _moments(region: Region, start: complex, way: complex) -> tuple[float, float]:
    """The area ahead of `start` times how far its middle is, and the same behind it."""

    def ahead(points: list[complex], way: complex) -> float:
        turned = [(point - start) * way.conjugate() for point in points]
        kept: list[complex] = []
        for a, b in zip(turned, turned[1:] + turned[:1], strict=True):
            if a.real >= 0:
                kept.append(a)
            if (a.real >= 0) != (b.real >= 0):
                kept.append(a + (b - a) * (a.real / (a.real - b.real)))
        return sum(
            (a.real + b.real) * (a.real * b.imag - a.imag * b.real) / 6
            for a, b in zip(kept, kept[1:] + kept[:1], strict=True)
        )

    def whole(way: complex) -> float:
        own = abs(ahead(_points(region.outside), way))
        return own - sum(abs(ahead(_points(hole), way)) for hole in region.holes)

    return whole(way), whole(-way)


def _expected(
    path: Path, region: Region, flat: FlatFace, *, is_rounded: bool
) -> tuple[float, float]:
    """The volume that has to come out, and how far off it can be. It is the area times
    the length of the path, less what goes to the inside of bends and turns."""
    area = flat.face.area
    middle = flat.face.center() - path.plane.origin
    seen = complex(middle.dot(path.plane.x_dir), middle.dot(path.plane.y_dir))
    off = seen - path.start
    found = area * path.length
    found -= area * sum(dot(off, bend) * weight for _, weight, bend in path.bends)
    # On a curve that isn't flat, Open CASCADE turns the outline a bit more or less than
    # `_Carried` does. For the solid that is as good, so this only looks for big faults.
    room = found * (1e-4 if all(piece.is_flat for piece in path.pieces) else 1e-2)
    for turn in path.turns:
        cut = 2 * math.tan(turn.angle / 2)
        if not is_rounded:
            found -= cut * area * dot(off, turn.inside)
            continue
        inside, outside = _moments(region, path.start, turn.inside)
        found += turn.angle * outside - cut * inside
        if not all(piece.is_straight for piece in turn.pieces):
            room += cut * inside  # What two bent ones share isn't as simple.
    return found, room


BROKEN = "Open CASCADE makes a broken solid here. Move or resize something a little."


# Sweeping


PLACES = 4
"""How many places for the seams are worth trying."""


def along(
    step: str,
    flat: FlatFace,
    region: Region,
    path: Path,
    *,
    is_rounded: bool = False,
    called: Mapping[str, str] | None = None,
) -> NamedSolid:
    """Sweep an area along a path. `flat` is its face in the plane of the path. Sharp
    turns are cut at an angle, or rounded. `called` has the names that people gave to
    lines, by id."""
    _check_bends(path, region)
    _check_turns(path, region, is_rounded=is_rounded)
    spine = _Spine(path)
    kind = BRepBuilderAPI_TransitionMode
    corner = (
        kind.BRepBuilderAPI_RoundCorner
        if is_rounded
        else kind.BRepBuilderAPI_RightCorner
    )

    def sweep(outline: TopoDS.TopoDS_Wire) -> BRepOffsetAPI_MakePipeShell:
        work = BRepOffsetAPI_MakePipeShell(spine.wire)
        work.SetTransitionMode(corner)
        return _carry_out(work, outline)

    try:
        outer, made = _put_together(
            step, flat, sweep, spine.tags, called, path.is_closed
        )
        want, room = _expected(path, region, flat, is_rounded=is_rounded)
        if not made.raw.is_valid or abs(volume(made.raw) - want) > room:
            raise Broken(BROKEN)
    except Broken as error:
        for turn in path.turns:
            for piece in turn.pieces:
                if not piece.is_straight and not piece.is_round:
                    message = "Open CASCADE can't make the sharp turn beside "
                    message += f'"{piece.called}" with this outline. Let the path run '
                    raise Broken(message + "smoothly into it.", piece.id) from error
        raise
    # Open CASCADE calls a solid that runs through itself valid.
    if not BRepAlgoAPI_Check(outer.wrapped, False, True).IsValid():
        message = "This would run into itself. Give the path more room, or make the "
        _refuse(message + "outline smaller.")
    return made


class _Spine:
    """A path for Open CASCADE."""

    def __init__(self, path: Path) -> None:
        builder = BRep_Builder()
        self.wire = TopoDS.TopoDS_Wire()
        builder.MakeWire(self.wire)
        self.tags: list[tuple[TopoDS.TopoDS_Shape, str]] = []
        """Its edges and corners, and what the sides that each makes have in
        brackets."""
        pieces = path.pieces
        starts = [it.at(it.t0) for it in pieces]
        corners = [BRepBuilderAPI_MakeVertex(gp_Pnt(*at)).Vertex() for at in starts]
        if path.is_closed:
            corners.append(corners[0])
        else:
            last = pieces[-1]
            at = gp_Pnt(*last.at(last.t1))
            corners.append(BRepBuilderAPI_MakeVertex(at).Vertex())
            starts.append(last.at(last.t1))
        places = [*starts, starts[0]]
        for index, piece in enumerate(pieces):
            gap = float(np.linalg.norm(piece.at(piece.t1) - places[index + 1]))
            builder.UpdateVertex(corners[index + 1], gap * 1.01 + EXACT)
            made = BRepBuilderAPI_MakeEdge(
                piece.curve, corners[index], corners[index + 1], piece.t0, piece.t1
            )
            if not made.IsDone():
                raise RuntimeError(f"{piece.called} makes no edge")
            edge = made.Edge()
            builder.Add(self.wire, edge)
            self.tags.append((edge, piece.id))
        self.wire.Closed(path.is_closed)
        numbers = {id(piece): number for number, piece in enumerate(pieces)}
        for turn, tag in zip(path.turns, turn_tags(path), strict=True):
            self.tags.append((corners[numbers[id(turn.pieces[1])]], tag))


def turn_tags(path: Path) -> list[str]:
    """What the sides round each turn have in brackets: the pieces before and after it.
    It is the same whichever way the path goes, unless two turns are between the same
    two pieces."""

    def ordered(a: str, b: str) -> str:
        return "-".join(sorted((a, b), key=lambda id: (len(id), id)))

    pairs = [(turn.pieces[0].id, turn.pieces[1].id) for turn in path.turns]
    plain = [ordered(*pair) for pair in pairs]
    return [
        name if plain.count(name) == 1 else "-".join(pair)
        for name, pair in zip(plain, pairs, strict=True)
    ]


def _carry_out(
    work: BRepOffsetAPI_MakePipeShell, outline: TopoDS.TopoDS_Wire
) -> BRepOffsetAPI_MakePipeShell:
    work.SetTolerance(PRECISE, PRECISE, 1e-4)
    work.SetMaxSegments(SEGMENTS)
    work.Add(outline, False, False)
    try:
        work.Build()
        if work.IsDone() and work.MakeSolid():
            return work
    except RuntimeError as error:  # What Open CASCADE says here is of no use.
        raise Broken(BROKEN) from error
    raise Broken(BROKEN)


def _faces(shapes: Iterable[TopoDS.TopoDS_Shape]) -> list[Face]:
    """Open CASCADE can give several in one shell."""
    return [face for shape in shapes for face in Shape(shape).faces()]


def _edges(shapes: Iterable[TopoDS.TopoDS_Shape]) -> list[Edge]:
    return [edge for shape in shapes for edge in Shape(shape).edges()]


def _put_together(
    step: str,
    flat: FlatFace,
    sweep: Callable[[TopoDS.TopoDS_Wire], BRepOffsetAPI_MakePipeShell],
    tags: Sequence[tuple[TopoDS.TopoDS_Shape, str]],
    called: Mapping[str, str] | None,
    is_closed: bool,
) -> tuple[Solid, NamedSolid]:
    """Sweep the outside of a face, and take out what its holes make. This gives both
    the outside alone and all of it."""

    def made(wire: Wire) -> NamedSolid:
        work = sweep(wire.wrapped)
        solid = Solid(TopoDS.Solid(work.Shape()))
        if volume(solid) < 0:
            solid = Solid(TopoDS.Solid(work.Shape().Reversed()))
        names: dict[Face, list[str]] = {face: [] for face in solid.faces()}
        if not is_closed:
            names[as_face(work.FirstShape())].append(f"{step}/start")
            names[as_face(work.LastShape())].append(f"{step}/end")
        parts = {face: tag for it, tag in tags for face in _faces(work.Generated(it))}
        own = set(wire.edges())
        for id, edge in flat.edges:
            if edge not in own:
                continue
            for face in _faces(work.Generated(edge.wrapped)):
                if face in names:
                    tag = parts.get(face, "") if tags else ""
                    names[face].append(f"{step}/{tagged(id, tag)}")
                    if called and id in called:
                        names[face].append(f"{step}/{tagged(called[id], tag)}")
        beside: dict[Edge, set[str]] = {}
        for face in names:
            for edge in face.edges():
                beside.setdefault(edge, set()).add(parts.get(face, ""))
        corners = set(wire.vertices())
        long: dict[Edge, list[str]] = {}
        for id, point in flat.points.items():
            if point not in corners:
                continue
            for edge in _edges(work.Generated(point.wrapped)):
                if len(between := beside.get(edge, set())) == 1:
                    long[edge] = [f"{step}/{tagged(id, *between)}"]
        if not all(names.values()):
            raise Broken(BROKEN)
        _settle_turns(names)
        return NamedSolid(solid, names, (step,), long)

    outer_wire = flat.face.outer_wire()
    holes = [wire for wire in flat.face.wires() if wire != outer_wire]
    outer = made(outer_wire)
    whole = _hollow(step, outer, [made(hole) for hole in holes]) if holes else outer
    assert isinstance(outer.raw, Solid)
    return outer.raw, whole


def _settle_turns(faces: Iterable[Face]) -> None:
    """Open CASCADE makes every line that goes round a turn a surface of revolution.
    Where that is a cylinder, this says so, so that it has a radius and an axis like any
    other. A place on both has the same two numbers, so all the edges stay right."""
    for face in faces:
        trimmed = BRep_Tool.Surface_s(face.wrapped)
        if not isinstance(trimmed, Geom_RectangularTrimmedSurface):
            continue
        turned = trimmed.BasisSurface()
        if not isinstance(turned, Geom_SurfaceOfRevolution):
            continue
        line = turned.BasisCurve()
        if isinstance(line, Geom_TrimmedCurve):
            line = line.BasisCurve()
        if isinstance(line, Geom_Line) and (tube := _cylinder(line, turned.Axis())):
            _put_on(face, tube)


def _cylinder(line: Geom_Line, around: gp_Ax1) -> Geom_CylindricalSurface | None:
    """What this line makes when it turns, if it is a cylinder."""
    if not line.Lin().Direction().IsParallel(around.Direction(), 1e-9):
        return None
    foot, up = _array(line.Lin().Location()), _array(line.Lin().Direction())
    center = _array(around.Location())
    out = foot - center
    out -= up * (out @ up)
    radius = float(np.linalg.norm(out))
    if radius <= CLEAR:
        return None
    place = gp_Ax3(gp_Pnt(*(foot - out)), gp_Dir(*up), gp_Dir(*out))
    if up @ _array(around.Direction()) < 0:
        place.YReverse()  # It turns the way it did.
    return Geom_CylindricalSurface(place, radius)


def _put_on(face: Face, surface: Geom_Surface) -> None:
    builder, here = BRep_Builder(), TopLoc_Location()
    # An edge knows where it runs on a face by the surface of that. Those that are only
    # a point have to come along too, and build123d leaves them out.
    edges: list[TopoDS.TopoDS_Edge] = []
    looking = TopExp_Explorer(face.wrapped, TopAbs_ShapeEnum.TopAbs_EDGE)
    while looking.More():
        edges.append(TopoDS.Edge(looking.Current()))
        looking.Next()
    if any(BRep_Tool.IsClosed_s(edge, face.wrapped) for edge in edges):
        return  # It goes all the way round, and its seam runs there twice.
    runs = [(edge, BRep_Tool.CurveOnSurface_s(edge, face.wrapped)[0]) for edge in edges]
    room = BRep_Tool.Tolerance_s(face.wrapped)
    builder.UpdateFace(face.wrapped, surface, here, room)
    for edge, run in runs:
        builder.UpdateEdge(edge, run, surface, here, BRep_Tool.Tolerance_s(edge))


def _hollow(step: str, outer: NamedSolid, holes: list[NamedSolid]) -> NamedSolid:
    """Take out what the holes make. Those lie inside and share no side with the rest,
    so this only has to put the faces together. Cutting takes seconds for a coil."""
    builder = BRep_Builder()
    shells = [TopoDS.TopoDS_Shell()]
    builder.MakeShell(shells[0])
    names: dict[Face, list[str]] = {}
    for name in (f"{step}/start", f"{step}/end"):
        ends = [face for face, own in outer.raw_names.items() if name in own]
        for end in ends:
            cap = BRepBuilderAPI_MakeFace(TopoDS.Face(end.wrapped))
            left = end.area
            for hole in holes:
                [face] = [it for it, own in hole.raw_names.items() if name in own]
                left -= face.area
                rim = face.outer_wire().wrapped
                same = face.normal_at().dot(end.normal_at()) > 0
                cap.Add(TopoDS.Wire(rim.Reversed()) if same else rim)
            if not cap.IsDone() or abs(Face(cap.Face()).area - left) > 1e-6 * left:
                raise Broken(BROKEN)
            builder.Add(shells[0], cap.Face())
            names[as_face(cap.Face())] = [name]
    is_closed = not names
    for face, own in outer.raw_names.items():
        if is_closed or own[0] not in (f"{step}/start", f"{step}/end"):
            builder.Add(shells[0], face.wrapped)
            names[face] = own
    for hole in holes:
        if is_closed:  # It is a hollow then, which has a shell of its own.
            shells.append(TopoDS.TopoDS_Shell())
            builder.MakeShell(shells[-1])
        for face, own in hole.raw_names.items():
            if is_closed or own[0] not in (f"{step}/start", f"{step}/end"):
                builder.Add(shells[-1], face.wrapped.Reversed())
                names[face] = own
    solid = TopoDS.TopoDS_Solid()
    builder.MakeSolid(solid)
    for shell in shells:
        shell.Closed(True)
        builder.Add(solid, shell)
    made = Solid(solid)
    edges = {
        edge: own for one in (outer, *holes) for edge, own in one.raw_edges.items()
    }
    return NamedSolid(
        made, {face: names[face] for face in made.faces()}, (step,), edges
    )


@dataclass(frozen=True)
class Helix:
    """Turns around an axis while going along it, like a spring or a screw. The outline
    says how far from the axis it is."""

    axis: Axis
    pitch: float
    """How far one turn goes along the axis."""
    turns: float
    is_left_handed: bool = False
    reverse: bool = False
    """Whether it goes the opposite way along the axis."""

    @property
    def height(self) -> float:
        """From where it starts to where it ends, for any one place on the outline."""
        return self.pitch * self.turns


def around(
    step: str,
    flat: FlatFace,
    region: Region,
    plane: Plane,
    axis: FlatAxis,
    helix: Helix,
    *,
    called: Mapping[str, str] | None = None,
) -> NamedSolid:
    """Sweep an area along a helix. `axis` is that of the helix as it lies in `plane`,
    which is the one of the outline."""
    off_axis = [
        off
        for run in region.outside
        for off in distances(run.shape, min(run.t0, run.t1), max(run.t0, run.t1), axis)
    ]
    if crosses(region, axis) or min(map(abs, off_axis)) < CLEAR:
        message = "The outline has to be beside the axis of the helix, and can't touch "
        _refuse(message + "or cross it.")
    _check_pitch(flat.face, region, axis, helix)
    middle = flat.face.center()
    line = axis.in_space(plane)
    up = line.direction * (-1 if helix.reverse else 1)
    foot = line.position + line.direction * line.direction.dot(middle - line.position)
    out = middle - foot
    place = gp_Ax3(gp_Pnt(*foot), gp_Dir(*up), gp_Dir(*out))
    path = BRepBuilderAPI_MakeWire()
    for edge in _coil(place, out.length, helix):
        path.Add(edge)
    if not path.IsDone():
        raise RuntimeError("the turns of a helix don't join up")
    spine = path.Wire()

    def sweep(outline: TopoDS.TopoDS_Wire) -> BRepOffsetAPI_MakePipeShell:
        work = BRepOffsetAPI_MakePipeShell(spine)
        work.SetMode(gp_Dir(*up))
        return _carry_out(work, outline)

    _, made = _put_together(step, flat, sweep, (), called, is_closed=False)
    want = flat.face.area * math.tau * out.length * helix.turns
    if not made.raw.is_valid or abs(volume(made.raw) - want) > want * 1e-5:
        raise Broken(BROKEN)
    return made


def _check_pitch(face: Face, region: Region, axis: FlatAxis, helix: Helix) -> None:
    """One turn has to stay clear of the next. In the plane through the axis, that is
    the outline again, moved by the pitch."""
    if helix.turns > MOST_TURNS:
        message = f"A helix can have {MOST_TURNS} turns at most, and this one has "
        _refuse(f"{message}{helix.turns:.4g}.")
    if helix.turns < 1 - 1e-3:
        return
    level = FlatAxis(axis.at, axis.way * -1j)
    high = [
        off
        for run in region.outside
        for off in distances(run.shape, min(run.t0, run.t1), max(run.t0, run.t1), level)
    ]
    size = max(high) - min(high)
    way = helix.axis.direction
    most = min(math.floor(helix.turns + 1e-3), math.ceil((size + CLEAR) / helix.pitch))
    for number in range(1, most + 1):
        if face.distance_to(face.translate(way * helix.pitch * number)) < CLEAR:
            message = f"The turns run into each other. They are {helix.pitch:.4g} mm "
            message += f"apart, and the outline is {size:.4g} mm wide along the axis. "
            _refuse(message + "Make the pitch bigger, or the outline smaller.")


def check_areas_apart(faces: Sequence[Face], helix: Helix) -> None:
    """One area has to stay clear of the turns of the others as well."""
    way = helix.axis.direction * helix.pitch
    for one, other in combinations(faces, 2):
        boxes = one.bounding_box(), other.bounding_box()
        reach = sum(box.diagonal for box in boxes)
        reach += (boxes[0].center() - boxes[1].center()).length
        most = min(math.floor(helix.turns + 1e-3), math.ceil(reach / helix.pitch))
        for number in (it for n in range(1, most + 1) for it in (n, -n)):
            if one.distance_to(other.translate(way * number)) < CLEAR:
                message = "The turns of two areas run into each other. Make the pitch "
                _refuse(message + "bigger, or move the areas.")


def _coil(place: gp_Ax3, radius: float, helix: Helix) -> list[TopoDS.TopoDS_Edge]:
    """The helix in quarter turns, so that each line makes a side for every one.

    With longer pieces, Open CASCADE often misses where a side meets something else. A
    cut then does nothing, or leaves out half a turn, and is still "valid".
    """
    around = Geom_CylindricalSurface(place, radius)
    turn = -math.tau if helix.is_left_handed else math.tau
    line = Geom2d_Line(gp_Pnt2d(0, 0), gp_Dir2d(turn, helix.pitch))
    size = math.hypot(math.tau, helix.pitch)
    count = max(1, math.ceil(helix.turns * QUARTERS - 1e-6))
    ends = [min(number / QUARTERS, helix.turns) for number in range(count)]
    edges: list[TopoDS.TopoDS_Edge] = []
    for start, end in pairwise([*ends, helix.turns]):
        edge = BRepBuilderAPI_MakeEdge(line, around, size * start, size * end).Edge()
        BRepLib.BuildCurves3d_s(edge)
        edges.append(edge)
    return edges
