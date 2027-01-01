"""Where the copies of an array go.

Everything here is a `Placing`, which puts the original where a copy is. What an axis or
a curve is has been looked up already. The middle of the original is only asked for
where it matters, as that can take a solid.
"""

import math
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from itertools import pairwise

import numpy as np
from build123d import Axis, Vector
from nanocct.GCPnts import GCPnts_AbscissaPoint
from nanocct.GeomAdaptor import GeomAdaptor_Curve
from nanocct.GeomAPI import GeomAPI_ProjectPointOnCurve
from nanocct.gp import gp_Pnt

from everydaycad.format_types import (
    CircleArray,
    CurveArray,
    LineArray,
    PointsArray,
    TransformArray,
)
from everydaycad.formulas import FormulaError, Formulas
from everydaycad.placing import DRAWN, Placing, moving, turning
from everydaycad.sweep import NEAR, Array, Piece, in_chain

MOST = 1000
"""How many there can be in one array. More than this is nearly always a mistake in a
formula, and would take minutes."""
SAME = 1e-6
"""How far a count can be from a whole number, and how much too short a curve can be for
one more copy, as a share of what is between two."""


class NotLaid(ValueError):
    """Why the copies can't go anywhere, and the field with what is wrong."""

    def __init__(self, why: str, field: str = "shape") -> None:
        super().__init__(why)
        self.field = field


@dataclass(frozen=True)
class Copy:
    id: str
    """Its number, or the id of its point."""
    placing: Placing


type Middle = Callable[[], Vector]


@dataclass(frozen=True)
class Given:
    """What an array goes by that is in the model, and not only in the step."""

    axis: Axis | None = None
    pieces: Sequence[Piece] = ()
    points: Mapping[str, Vector] = field(default_factory=dict)
    """Where the points of its sketch are, with the first one."""


type Shape = LineArray | CircleArray | CurveArray | TransformArray | PointsArray


def lay(shape: Shape, given: Given, formulas: Formulas, middle: Middle) -> list[Copy]:
    """All copies, also those that are skipped, without the original. Raises `NotLaid`,
    or `NotSwept` if the pieces of a curve don't meet."""
    match shape:
        case LineArray():
            places = _line(shape, given, formulas)
        case CircleArray():
            places = _circle(shape, given, formulas, middle)
        case CurveArray():
            places = _curve(shape, given, formulas, middle)
        case TransformArray():
            places = _transform(shape, given, formulas)
        case PointsArray():
            first = given.points[shape.first]
            _few(len(given.points), "shape/sketch")
            return [
                Copy(id, moving(tuple(at - first)))
                for id, at in given.points.items()
                if id != shape.first
            ]
    return [Copy(str(number), it) for number, it in enumerate(places, 2)]


def _size(
    work_out: Callable[[float | str], float], size: float | str, where: str
) -> float:
    try:
        return work_out(size)
    except FormulaError as error:
        raise NotLaid(str(error), f"shape/{where}") from error


def _count(size: float | str, formulas: Formulas) -> int:
    number = _size(formulas.number, size, "count")
    if abs(number - round(number)) > SAME:
        message = f"The count has to be a whole number, and this is {number:g}."
        raise NotLaid(message, "shape/count")
    if number < 1 - SAME:
        message = "The count has to be 1 or more, as the original is one of them."
        raise NotLaid(message, "shape/count")
    return _few(round(number), "shape/count")


def _odd(count: int) -> int:
    """A count with the original in the middle."""
    if count % 2 == 0:
        message = "Both ways needs an odd count, such as 3 or 5."
        raise NotLaid(message, "shape/count")
    return count


def _steps(count: int, *, both_ways: bool) -> list[int]:
    """How many steps each copy is from the original, by their numbers. Going both ways,
    they take turns, so a larger count only adds some at the ends."""
    if not both_ways:
        return [*range(1, count)]
    return [it * way for it in range(1, count // 2 + 1) for way in (1, -1)]


def _few(number: int, where: str) -> int:
    if number > MOST:
        message = f"That makes {number:,}, and an array can have up to {MOST:,}."
        raise NotLaid(message, where)
    return number


def _apart(size: float | str, formulas: Formulas) -> float:
    distance = _size(formulas.length, size, "distance")
    if distance <= 0:
        raise NotLaid("The distance has to be more than 0.", "shape/distance")
    return distance


def _too_far(distance: float, there: float, each_way: bool = False) -> NotLaid:
    message = f"The distance is {distance:g} mm, and there is only {there:.4g} mm "
    message += "each way" if each_way else "to go along"
    return NotLaid(f"{message}, so no copy fits.", "shape/distance")


def _by(by: Sequence[float | str] | None, formulas: Formulas) -> Vector:
    return Vector(
        *(
            _size(formulas.length, it, f"by/item {number}")
            for number, it in enumerate(by or (0, 0, 0), 1)
        )
    )


def _line(shape: LineArray, given: Given, formulas: Formulas) -> list[Placing]:
    count = _count(shape.count, formulas)
    if shape.both_ways:
        _odd(count)
    if shape.by is not None:
        step = _by(shape.by, formulas)
        if not step.length:
            message = "Give X, Y or Z a distance, or all copies are on the original."
            raise NotLaid(message, "shape/by")
    else:
        assert given.axis and shape.distance is not None  # `check` made sure
        step = given.axis.direction * _apart(shape.distance, formulas)
        step = step * (-1 if shape.reverse and not shape.both_ways else 1)
    share = 1 / max(count - 1, 1) if shape.to_last else 1
    return [
        moving(tuple(step * (number * share)))
        for number in _steps(count, both_ways=shape.both_ways)
    ]


def _circle(
    shape: CircleArray, given: Given, formulas: Formulas, middle: Middle
) -> list[Placing]:
    assert given.axis
    axis = given.axis
    all_round = 360.0
    if shape.angle is not None:
        all_round = _size(formulas.angle, shape.angle, "angle")
        if not 0 < all_round < 360:
            message = "The angle has to be more than 0 and less than 360. Leave it out "
            raise NotLaid(message + "to go all the way around.", "shape/angle")
    is_full = shape.angle is None
    if shape.count is not None:
        count = _count(shape.count, formulas)
        if shape.both_ways:
            _odd(count)
        step = all_round / (count if is_full else max(count - 1, 1))
    else:
        assert shape.distance is not None
        distance = _apart(shape.distance, formulas)
        off = middle() - axis.position
        radius = off.cross(axis.direction).length
        if radius < NEAR:
            message = "The original is right on the axis, so a distance along the "
            message += "circle says nothing. Give a count."
            raise NotLaid(message, "shape/distance")
        step = math.degrees(distance / radius)
        there = all_round / 2 if shape.both_ways else all_round
        fit = math.floor(there / step + SAME)
        if not fit:
            raise _too_far(distance, math.radians(there) * radius, shape.both_ways)
        if shape.both_ways:
            fit *= 2
        count = _few(max(fit, 1) if is_full else fit + 1, "shape/distance")
        if is_full:
            step = all_round / count
    is_reversed = shape.reverse and not shape.both_ways
    way = tuple(axis.direction * (-1 if is_reversed else 1))
    about = tuple(axis.position)
    return [
        turning(step * number, way, about)
        for number in _steps(count, both_ways=shape.both_ways)
    ]


def _transform(
    shape: TransformArray, given: Given, formulas: Formulas
) -> list[Placing]:
    count = _count(shape.count, formulas)
    by = _by(shape.by, formulas)
    angle = 0.0
    if shape.angle is not None:
        angle = _size(formulas.angle, shape.angle, "angle")
    if not by.length and not angle % 360:
        message = "This doesn't move or turn anything, so all copies are on the "
        raise NotLaid(f"{message}original.")
    each = DRAWN
    if given.axis and angle:
        about = tuple(given.axis.position)
        each = turning(angle, tuple(given.axis.direction), about)
    each = each.then(moving(tuple(by)))
    places: list[Placing] = []
    now = DRAWN
    for _ in range(1, count):
        now = now.then(each)
        places.append(now)
    return places


# Along a curve


@dataclass(frozen=True)
class _Track:
    """Pieces end to end, seen by how far along them something is."""

    pieces: list[Piece]
    is_closed: bool

    def __post_init__(self) -> None:
        assert self.pieces

    @property
    def length(self) -> float:
        return sum(it.length for it in self.pieces)

    def nearest(self, to: Vector) -> float:
        """How far along the place that is nearest to this point is. Of two that are as
        near, the first."""
        best = (math.inf, 0.0)
        before = 0.0
        goal = np.array(tuple(to))
        for piece in self.pieces:
            places = [piece.t0, piece.t1]
            found = GeomAPI_ProjectPointOnCurve(
                gp_Pnt(*to), piece.curve, piece.t0, piece.t1
            )
            places += [found.Parameter(it + 1) for it in range(found.NbPoints())]
            for t in places:
                off = float(np.linalg.norm(piece.at(t) - goal))
                if off < best[0] - NEAR:
                    best = off, before + piece.part(piece.t0, t).length
            before += piece.length
        return best[1]

    def reversed(self) -> "_Track":
        return _Track([it.reversed() for it in reversed(self.pieces)], self.is_closed)

    def look(self, along: float) -> tuple[int, float]:
        """The piece that this far along is on, and where on it."""
        for index, piece in enumerate(self.pieces):
            if along <= piece.length + SAME or index == len(self.pieces) - 1:
                break
            along -= piece.length
        along = min(max(along, 0.0), piece.length)
        if piece.is_straight:
            return index, piece.t0 + along
        adaptor = GeomAdaptor_Curve(piece.curve, piece.t0, piece.t1)
        found = GCPnts_AbscissaPoint(adaptor, along, piece.t0)
        return index, found.Parameter()


def _curve(
    shape: CurveArray, given: Given, formulas: Formulas, middle: Middle
) -> list[Placing]:
    pieces, is_closed = in_chain(given.pieces)
    track = _Track(pieces, is_closed)
    if shape.reverse:
        track = track.reversed()
    length = track.length
    start = track.nearest(middle())
    if is_closed:
        start %= length
    left = length if is_closed else length - start
    if left < NEAR:
        message = "The original is at the end of the curve, so nothing is left to go "
        raise NotLaid(f"{message}along. Turn the direction around.", "shape/reverse")
    if shape.count is not None:
        count = _count(shape.count, formulas)
        step = left / (count if is_closed else max(count - 1, 1))
    else:
        assert shape.distance is not None
        step = _apart(shape.distance, formulas)
        fit = math.floor(left / step + SAME)
        if not fit:
            raise _too_far(step, left)
        count = _few(max(fit, 1) if is_closed else fit + 1, "shape/distance")
        if is_closed:
            step = left / count
    along = [start + step * number for number in range(count)]
    places = [track.look(it % length if is_closed else it) for it in along]
    spots = [track.pieces[index].at(t) for index, t in places]
    if not shape.align:
        return [moving((spot - spots[0]).tolist()) for spot in spots[1:]]
    found: list[Placing] = []
    up = _up(track.pieces)
    turn = DRAWN
    at = places[0]
    for place, spot in zip(places[1:], spots[1:], strict=True):
        for before, after in _ways(track, at, place):
            turn = turn.then(_turn(before, after, up))
        at = place
        # Turned around the place where the original is, and then moved.
        back = moving((-spots[0]).tolist())
        found.append(back.then(turn).then(moving(spot.tolist())))
    return found


def _up(pieces: Sequence[Piece]) -> Array:
    """The way that is the most square to all of the curve."""
    ways = np.array([look.ahead for piece in pieces for look in piece.looks])
    up: Array = np.linalg.svd(ways)[2][2] if len(ways) > 2 else np.zeros(3)
    if not up.any():
        up = np.linalg.svd(np.vstack([ways, np.zeros((3, 3))]))[2][2]
    return up


def _ways(
    track: _Track, start: tuple[int, float], end: tuple[int, float]
) -> list[tuple[Array, Array]]:
    """Which way the curve goes, in small steps from one place to a later one. On a
    curve in space, how it turns on the way matters too."""
    count = len(track.pieces)
    ways = [track.pieces[start[0]].look(start[1]).ahead]
    index, t = start
    if index > end[0] or (index == end[0] and t > end[1] + SAME):
        last = end[0] + count  # past the start of a closed one
    else:
        last = end[0]
    for place in range(index, last + 1):
        piece = track.pieces[place % count]
        begin = t if place == index else piece.t0
        stop = end[1] if place == last else piece.t1
        share = abs(stop - begin) / (piece.t1 - piece.t0)
        finest = 1 if piece.is_straight else (8 if piece.is_round else 64)
        steps = 1 + math.ceil(finest * share)
        ways += [piece.look(float(it)).ahead for it in np.linspace(begin, stop, steps)]
    return list(pairwise(ways))


def _turn(before: Array, after: Array, up: Array) -> Placing:
    """The smallest turn from one way to another."""
    around = np.cross(before, after)
    size = float(np.linalg.norm(around))
    if size < 1e-12:
        if before @ after > 0:
            return DRAWN
        around = up  # right back, which any turn would do
    return turning(
        math.degrees(math.atan2(size, float(before @ after))), around.tolist()
    )
