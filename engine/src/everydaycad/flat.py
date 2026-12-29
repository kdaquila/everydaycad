"""Lines, arcs, circles and curves in a sketch's own x and y, and where they meet.

A place is a complex number here, x + yi, which keeps the sums short. On every shape,
`t` runs from 0 at its start to 1 at its end. A whole circle goes on past 1.

This doesn't use the CAD libraries. Where two shapes come within `TOUCH` of each other,
they touch, as points in a file are rounded.
"""

import cmath
import math
from collections.abc import Iterable, Iterator, Mapping
from dataclasses import dataclass
from itertools import pairwise, product
from typing import Literal

from everydaycad.format_types import Arc, Circle, Conic, Curve, Line, Sketch
from everydaycad.relations import Place, SketchError

TOUCH = 5e-6  # mm
SHORT = 0.1  # mm, the longest stretch along which two shapes can just touch
MOST_CLOSE = (
    200  # short pieces of two shapes that may touch. Curves cross 9 times at most
)
REACH = 1 / 3  # how far an automatic handle goes, of the way to the other end

type Box = tuple[float, float, float, float]


def cross(a: complex, b: complex) -> float:
    return a.real * b.imag - a.imag * b.real


def dot(a: complex, b: complex) -> float:
    return a.real * b.real + a.imag * b.imag


@dataclass(frozen=True)
class Straight:
    start: complex
    end: complex

    def at(self, t: float) -> complex:
        return self.start + (self.end - self.start) * t

    def way(self, t: float) -> complex:
        return self.end - self.start

    def hull(self, t0: float, t1: float) -> list[complex]:
        """Points that this stretch lies between."""
        return [self.at(t0), self.at(t1)]

    def off_straight(self, t0: float, t1: float) -> float:
        """How far this stretch gets from a straight line, at most."""
        return 0

    def swept(self, t0: float, t1: float) -> float:
        """The area between this stretch and 0, 0. Positive going counter-clockwise."""
        return cross(self.at(t0), self.at(t1)) / 2

    def nearest(self, place: complex) -> float:
        way = self.end - self.start
        return _within(dot(place - self.start, way) / abs(way) ** 2)


@dataclass(frozen=True)
class Round:
    """An arc, always counter-clockwise, or a circle."""

    center: complex
    radius: float
    angle: float
    """Where it starts, in radians."""
    turn: float
    """How far round it goes, in radians."""

    @property
    def is_whole(self) -> bool:
        return self.turn == math.tau

    def at(self, t: float) -> complex:
        return self.center + cmath.rect(self.radius, self.angle + self.turn * t)

    def way(self, t: float) -> complex:
        return cmath.rect(self.radius * self.turn, self.angle + self.turn * t) * 1j

    def hull(self, t0: float, t1: float) -> list[complex]:
        count = math.ceil((t1 - t0) * self.turn / (math.pi / 2) + 1e-9)
        step = (t1 - t0) / count
        half = step * self.turn / 2
        points = [self.at(t0)]
        for number in range(count):  # with the corner where the tangents meet
            middle = self.at(t0 + step * (number + 0.5)) - self.center
            points.append(self.center + middle / math.cos(half))
            points.append(self.at(t0 + step * (number + 1)))
        return points

    def off_straight(self, t0: float, t1: float) -> float:
        half = (t1 - t0) * self.turn / 2
        return self.radius * (1 - math.cos(half)) if half < math.pi else math.inf

    def swept(self, t0: float, t1: float) -> float:
        there = cross(self.center, self.at(t1) - self.at(t0))
        return (there + self.radius**2 * (t1 - t0) * self.turn) / 2

    def nearest(self, place: complex) -> float:
        return self.towards(place - self.center)

    def towards(self, way: complex) -> float:
        """Where it is, seen from its center, or else its nearest end."""
        past = (cmath.phase(way) - self.angle) % math.tau
        if past <= self.turn:
            return past / self.turn
        return 1 if past - self.turn < math.tau - past else 0


@dataclass(frozen=True)
class Bent:
    """A cubic curve, with its two ends and its two handles."""

    poles: tuple[complex, complex, complex, complex]

    def at(self, t: float) -> complex:
        a, b, c, d = self.poles
        u = 1 - t
        return u * u * u * a + 3 * u * t * (u * b + t * c) + t * t * t * d

    def way(self, t: float) -> complex:
        a, b, c, d = self.poles
        u = 1 - t
        return 3 * (u * u * (b - a) + 2 * u * t * (c - b) + t * t * (d - c))

    def hull(self, t0: float, t1: float) -> list[complex]:
        third = (t1 - t0) / 3
        start, end = self.at(t0), self.at(t1)
        return [start, start + self.way(t0) * third, end - self.way(t1) * third, end]

    def off_straight(self, t0: float, t1: float) -> float:
        a, b, c, d = self.hull(t0, t1)
        return max(abs(b - a - (d - a) / 3), abs(c - a - (d - a) * 2 / 3))

    def swept(self, t0: float, t1: float) -> float:
        a, b, c, d = self.hull(t0, t1)
        ends = 6 * cross(a, b) + 3 * cross(a, c) + cross(a, d)
        return (ends + 3 * cross(b, c) + 3 * cross(b, d) + 6 * cross(c, d)) / 20

    def nearest(self, place: complex) -> float:
        found = [_within(root.real) for root in self.feet(place)]
        return min((0.0, 1.0, *found), key=lambda t: abs(self.at(t) - place))

    def feet(self, place: complex) -> list[complex]:
        """Where it goes straight past a place, whether that is in between its ends or
        not. The ones that aren't real numbers are no places on it."""
        import numpy as np  # which scripts that measure nothing don't need to load

        # Seen from there, the curve and the way it goes are square to each other.
        a, b, c, d = self.poles
        gap = (d - a + 3 * (b - c), 3 * (c - 2 * b + a), 3 * (b - a), a - place)
        way = (3 * gap[0], 2 * gap[1], gap[2])
        slope = np.zeros(6)
        for i, one in enumerate(gap):
            for j, other in enumerate(way):
                slope[i + j] += dot(one, other)
        return [complex(root) for root in np.roots(slope)]

    def turns(self, along: complex) -> list[float]:
        """Where it runs this way, whether it is in between its ends or not."""
        import numpy as np

        a, b, c, d = (cross(along, pole) for pole in self.poles)
        slope = [d - a + 3 * (b - c), 2 * (c - 2 * b + a), b - a]
        return [root.real for root in np.roots(slope) if abs(root.imag) < 1e-9]

    def meets_itself(self) -> tuple[float, float] | None:
        """Where a curve that makes a loop crosses itself."""
        a, b, c, d = self.poles
        first, second, third = 3 * (b - a), 3 * (c - 2 * b + a), d - a + 3 * (b - c)
        size = cross(third, second)
        if abs(size) < 1e-12 * max(map(abs, (first, second, third))) ** 2:
            return None
        # With s and t for the two places: s + t, and s² + st + t².
        total = cross(first, third) / size
        square = cross(second, first) / size
        apart = 4 * square - 3 * total**2  # (s - t)²
        if apart <= 0:
            return None
        low = (total - math.sqrt(apart)) / 2
        high = (total + math.sqrt(apart)) / 2
        near = 1e-9
        if low < -near or high > 1 + near or abs(self.at(low) - self.at(high)) > TOUCH:
            return None
        return _within(low), _within(high)


@dataclass(frozen=True)
class Bow:
    """A conic curve: part of an ellipse, parabola or hyperbola. It is a quadratic curve
    whose corner has another weight than its two ends, which have 1."""

    start: complex
    corner: complex
    end: complex
    weight: float

    def _blend(self, s: float, t: float) -> tuple[complex, float]:
        """A place times its weight, and that weight. With twice the same it is one on
        the curve, and otherwise the corner of the stretch between the two."""
        a, b, c = (1 - s) * (1 - t), (s + t - 2 * s * t) * self.weight, s * t
        return a * self.start + b * self.corner + c * self.end, a + b + c

    def at(self, t: float) -> complex:
        place, weight = self._blend(t, t)
        return place / weight

    def _slopes(self, t: float) -> tuple[complex, float, complex, float]:
        """How fast both of those change, and how fast that does."""
        way = self.weight * self.corner
        turn = self.start - 2 * way + self.end
        turn_weight = 2 - 2 * self.weight
        return (
            2 * (way - self.start + turn * t),
            2 * (self.weight - 1) + 2 * turn_weight * t,
            2 * turn,
            2 * turn_weight,
        )

    def way(self, t: float) -> complex:
        first, first_weight, _, _ = self._slopes(t)
        return (first - self.at(t) * first_weight) / self._blend(t, t)[1]

    def bend(self, t: float) -> complex:
        """How fast the way changes."""
        _, first, second, second_weight = self._slopes(t)
        whole = second - 2 * self.way(t) * first - self.at(t) * second_weight
        return whole / self._blend(t, t)[1]

    def hull(self, t0: float, t1: float) -> list[complex]:
        place, weight = self._blend(t0, t1)
        return [self.at(t0), place / weight, self.at(t1)]

    def part(self, t0: float, t1: float) -> "Bow":
        """The same stretch, as a curve of its own."""
        weights = [self._blend(*pair)[1] for pair in ((t0, t0), (t0, t1), (t1, t1))]
        weight = weights[1] / math.sqrt(weights[0] * weights[2])
        start, corner, end = self.hull(t0, t1)
        return Bow(start, corner, end, weight)

    def steady(self, t0: float = 0.0, t1: float = 1.0) -> list[float]:
        """Where to cut it, so that each piece goes along at nearly one pace. With its
        corner far heavier than its ends, it is nearly at the corner all of the time."""
        if 0.9 < self.part(t0, t1).weight < 1.1:
            return []
        a, b = (math.sqrt(self._blend(t, t)[1]) for t in (t0, t1))
        middle = t0 + (t1 - t0) * a / (a + b)
        return [*self.steady(t0, middle), middle, *self.steady(middle, t1)]

    def off_straight(self, t0: float, t1: float) -> float:
        start, corner, end = self.hull(t0, t1)
        return abs(corner - (start + end) / 2)

    def swept(self, t0: float, t1: float) -> float:
        part = self.part(t0, t1)
        side = part.end - part.start
        beside = cross(part.corner - part.start, side) * _filled(part.weight)
        return (cross(part.start, part.end) + beside) / 2

    def nearest(self, place: complex) -> float:
        found = [_within(root.real) for root in self.feet(place)]
        return min((0.0, 1.0, *found), key=lambda t: abs(self.at(t) - place))

    def feet(self, place: complex) -> list[complex]:
        """The same as for a cubic curve."""
        import numpy as np  # which scripts that measure nothing don't need to load

        # Seen from there, the curve and the way it goes are square to each other.
        a = self.start - place
        b, c = (self.corner - place) * self.weight, self.end - place
        gap = np.array([a - 2 * b + c, 2 * (b - a), a])
        weight = np.array([2 - 2 * self.weight, 2 * self.weight - 2, 1.0])
        way = np.polysub(
            np.polymul(np.polyder(gap), weight), np.polymul(gap, np.polyder(weight))
        )
        slope = np.polymul(gap.real, way.real)
        slope = np.polyadd(slope, np.polymul(gap.imag, way.imag))
        return [complex(root) for root in np.roots(slope)]

    def turns(self, along: complex) -> list[float]:
        """Where it runs this way, whether it is in between its ends or not."""
        import numpy as np

        a, b, c = (cross(along, it) for it in (self.start, self.corner, self.end))
        b *= self.weight
        # As in `nearest`, with what is t³ in both halves gone.
        gap = (a - 2 * b + c, 2 * (b - a), a)
        weight = (2 - 2 * self.weight, 2 * self.weight - 2, 1.0)
        slope = [
            gap[0] * weight[1] - gap[1] * weight[0],
            2 * (gap[0] * weight[2] - gap[2] * weight[0]),
            gap[1] * weight[2] - gap[2] * weight[1],
        ]
        return [root.real for root in np.roots(slope) if abs(root.imag) < 1e-9]


def _filled(weight: float) -> float:
    """How much of the triangle between its ends and its corner lies inside a conic."""
    if abs(weight - 1) < 1e-4:
        return 2 / 3 + 4 / 15 * (weight - 1)
    if weight < 1:  # like part of a circle, which is this many radians half
        half, side = math.acos(weight), math.sqrt(1 - weight**2)
        return weight * (half - side * weight) / side**3
    side = math.sqrt(weight**2 - 1)
    return weight * (weight * side - math.acosh(weight)) / side**3


type Flat = Straight | Round | Bent | Bow


class TooClose(Exception):
    """Two shapes run beside each other, too close to say where they meet."""


def _within(t: float) -> float:
    return min(max(t, 0.0), 1.0)


# From a sketch


def read_shapes(
    sketch: Sketch, solved: Place, *, guides: bool = False
) -> dict[str, Flat]:
    """Every shape by id, where solving put it. Construction lines only with `guides`.

    Raises `SketchError` for one that has no length, or folds back on itself.
    """
    places = {id: complex(*at) for id, at in solved.points.items()}
    found: dict[str, Flat] = {}
    for shape in sketch.shapes:
        if shape.construction and not guides:
            continue
        match shape:
            case Circle():
                center = places[shape.center]
                found[shape.id] = Round(center, solved.radii[shape.id], 0, math.tau)
            case Arc():
                center, start, end = (
                    places[id] for id in (shape.center, shape.start, shape.end)
                )
                if abs(end - start) < TOUCH:
                    message = f"Arc {shape.id} ends where it starts. Use a circle."
                    raise SketchError(message)
                turn = cmath.phase((end - center) / (start - center)) % math.tau
                angle = cmath.phase(start - center)
                found[shape.id] = Round(center, solved.radii[shape.id], angle, turn)
            case Line():
                start, end = places[shape.start], places[shape.end]
                if abs(end - start) < TOUCH:
                    raise SketchError(f"Line {shape.id} has no length.")
                found[shape.id] = Straight(start, end)
            case Curve():
                found[shape.id] = _bend(sketch, shape, places)
            case Conic():
                rho = shape.rho
                if isinstance(rho, str):
                    rho = solved.rhos[shape.id]
                found[shape.id] = _bow(shape, rho, places)
    return found


def _bow(conic: Conic, rho: float, places: Mapping[str, complex]) -> Flat:
    start, corner, end = (places[id] for id in (conic.start, conic.corner, conic.end))
    way = end - start
    if abs(way) < TOUCH:
        message = f"Conic {conic.id} ends where it starts, so it has no shape."
        raise SketchError(f"{message} Move one of its ends.")
    if abs(cross(corner - start, way)) < 1e-9 * abs(way) ** 2:
        if not -1e-9 <= dot(corner - start, way) / abs(way) ** 2 <= 1 + 1e-9:
            message = f"Conic {conic.id} folds back on itself. Move its corner."
            raise SketchError(message)
        return Straight(start, end)
    return Bow(start, corner, end, rho / (1 - rho))


type Side = Literal["start", "end"]
type End = tuple[Line | Arc | Curve | Conic, Side]
SIDES: tuple[Side, Side] = ("start", "end")


def _bend(sketch: Sketch, curve: Curve, places: Mapping[str, complex]) -> Flat:
    a, d = places[curve.start], places[curve.end]
    b = a + handle_of(sketch, places, (curve, "start"))
    c = d + handle_of(sketch, places, (curve, "end"))
    if max(abs(b - a), abs(c - a), abs(d - a)) < TOUCH:
        raise SketchError(f"Curve {curve.id} has no length.")
    # One without any bend is a straight line, and makes a flat side.
    way = d - a
    if abs(way) > TOUCH and all(
        abs(cross(at - a, way)) < 1e-9 * abs(way) ** 2 for at in (b, c)
    ):
        if any(
            not -1e-9 <= dot(at - a, way) / abs(way) ** 2 <= 1 + 1e-9 for at in (b, c)
        ):
            message = f"Curve {curve.id} folds back on itself. Shorten its handles."
            raise SketchError(message)
        return Straight(a, d)
    if abs(way) <= TOUCH and abs(cross(b - a, c - a)) < 1e-9 * abs(b - a) * abs(c - a):
        raise SketchError(f"Curve {curve.id} folds back on itself. Move its handles.")
    return Bent((a, b, c, d))


# The same rules as in the page's `handles.ts`, and `docs/file-format.md`.


def handle_of(sketch: Sketch, places: Mapping[str, complex], end: End) -> complex:
    """Where the handle at one end of a curve is, from that end."""
    curve, side = end
    assert isinstance(curve, Curve)
    own = curve.start_handle if side == "start" else curve.end_handle
    if own is not None:
        return complex(*own)
    here = point_of(end)
    if not any(p.id == here and p.type == "automatic" for p in sketch.points):
        return 0
    partner = partner_of(sketch, end)
    if not partner:
        return 0
    back = way_out(places, partner)
    is_curve = isinstance(partner[0], Curve)
    way = way_out(places, end) - back if is_curve else -back
    return unit(way) * abs(places[curve.end] - places[curve.start]) * REACH


def partner_of(sketch: Sketch, end: End) -> End | None:
    """What goes on from this end, if that is exactly one thing."""
    curve, side = end
    others: list[End] = [
        (shape, other)
        for shape in sketch.shapes
        if not isinstance(shape, Circle) and shape.construction == curve.construction
        for other in SIDES
        if point_of((shape, other)) == point_of(end)
        and (shape.id, other) != (curve.id, side)
    ]
    return others[0] if len(others) == 1 else None


def lined_up(sketch: Sketch, solved: Place) -> Sketch:
    """The same as `line_up_handles`, but as a new sketch."""
    if any(point.type in {"symmetric", "smooth"} for point in sketch.points):
        sketch = sketch.model_copy(deep=True)
        line_up_handles(sketch, solved)
    return sketch


def line_up_handles(sketch: Sketch, solved: Place) -> None:
    """Turn handles back in line with the line, arc or conic that they go on from, after
    that moved, at points that say so. The page's `settle` does the same."""
    places = {id: complex(*at) for id, at in solved.points.items()}
    kept = {p.id for p in sketch.points if p.type in {"symmetric", "smooth"}}
    for curve in sketch.shapes:
        if not isinstance(curve, Curve):
            continue
        for side in SIDES:
            own = curve.start_handle if side == "start" else curve.end_handle
            partner = partner_of(sketch, (curve, side))
            if own is None or partner is None or isinstance(partner[0], Curve):
                continue
            handle = complex(*own)
            turned = -way_out(places, partner) * abs(handle)
            if point_of((curve, side)) not in kept or abs(turned) < 1e-6:
                continue
            if abs(turned - handle) > 1e-5:
                now = round(turned.real, 6) + 0.0, round(turned.imag, 6) + 0.0
                if side == "start":
                    curve.start_handle = now
                else:
                    curve.end_handle = now


def point_of(end: End) -> str:
    shape, side = end
    return shape.start if side == "start" else shape.end


def way_out(places: Mapping[str, complex], end: End) -> complex:
    """Which way a line, arc or conic leaves its end, with a length of 1."""
    shape, side = end
    here = places[point_of(end)]
    if isinstance(shape, Arc):
        out = unit(here - places[shape.center])
        return out * 1j if side == "start" else out * -1j
    if isinstance(shape, Conic):
        # Its corner can be right on an end.
        far = places[shape.end if side == "start" else shape.start]
        return unit(places[shape.corner] - here) or unit(far - here)
    return unit(places[shape.end if side == "start" else shape.start] - here)


def unit(way: complex) -> complex:
    return way / abs(way) if abs(way) >= 1e-6 else 0


# Where two of them meet


@dataclass(frozen=True)
class Hit:
    s: float
    """Where on the first shape."""
    t: float
    """Where on the second."""
    place: complex
    is_end: bool
    """Whether one of the two ends here."""


def box_of(shape: Flat) -> Box:
    return _box(shape.hull(0, 1))


def _box(points: Iterable[complex]) -> Box:
    x, y = zip(*((p.real, p.imag) for p in points), strict=True)
    return min(x), min(y), max(x), max(y)


def _apart(a: Box, b: Box) -> bool:
    return (
        a[0] > b[2] + TOUCH
        or b[0] > a[2] + TOUCH
        or a[1] > b[3] + TOUCH
        or b[1] > a[3] + TOUCH
    )


def _beside(one: list[complex], other: list[complex]) -> bool:
    """Whether all of `other` is to one side of `one`, seen along it. That tells slanted
    ones apart that have boxes which overlap."""
    way = one[-1] - one[0]
    if not way:
        return False
    way /= abs(way)
    off = [cross(way, point - one[0]) for point in one]
    away = [cross(way, point - one[0]) for point in other]
    return min(away) > max(off) + TOUCH or max(away) < min(off) - TOUCH


def meet(a: Flat, b: Flat) -> list[Hit]:
    """Every place where two shapes cross, touch, or start or stop running together."""
    if isinstance(a, Round) and a.is_whole:  # `_thin` wants one that isn't, if any
        return [Hit(hit.t, hit.s, hit.place, hit.is_end) for hit in _meet(b, a)]
    return _meet(a, b)


def _meet(a: Flat, b: Flat) -> list[Hit]:
    size = min(_size(box_of(a)), _size(box_of(b)))
    ends: list[Hit] = []
    for s in () if _is_whole(a) else (0.0, 1.0):
        t = b.nearest(place := a.at(s))
        if abs(b.at(t) - place) < TOUCH:
            ends.append(Hit(s, t, place, is_end=True))
    for t in () if _is_whole(b) else (0.0, 1.0):
        s = a.nearest(place := b.at(t))
        if abs(a.at(s) - place) < TOUCH:
            ends.append(Hit(s, t, place, is_end=True))
    ends.sort(key=lambda hit: hit.s)
    if any(
        abs(one.place - other.place) > min(SHORT, size / 10)
        and _run_together(a, one.s, other.s, b)
        for one, other in pairwise(ends)
    ):
        return ends  # Two lines or curves like that don't cross anywhere else.
    found = [
        Hit(s, t, a.at(s), is_end=False)
        for s, t in _crossings(a, b)
        if abs(a.at(s) - b.at(t)) < TOUCH
    ]
    return _thin(a, b, sorted([*ends, *found], key=lambda hit: hit.s), size)


def _is_whole(shape: Flat) -> bool:
    return isinstance(shape, Round) and shape.is_whole


def _size(box: Box) -> float:
    return math.hypot(box[2] - box[0], box[3] - box[1])


def _run_together(a: Flat, s0: float, s1: float, b: Flat) -> bool:
    """Whether a stretch of `a` stays on `b`."""
    for part in (0.5, 0.25, 0.75, 0.1, 0.9):
        place = a.at(s0 + (s1 - s0) * part)
        if abs(b.at(b.nearest(place)) - place) > TOUCH:
            return False
    return True


def _thin(a: Flat, b: Flat, hits: list[Hit], size: float) -> list[Hit]:
    """One hit for each place where they touch, at the end of one if it's there."""
    kept: list[Hit] = []
    for hit in hits:
        last = kept[-1] if kept else None
        if (
            last
            and not (last.is_end and hit.is_end)
            and abs(last.place - hit.place) < min(SHORT, size / 10)
            and _run_together(a, last.s, hit.s, b)
        ):
            if hit.is_end:
                kept[-1] = hit
        else:
            kept.append(hit)
    return kept


def _crossings(a: Flat, b: Flat) -> Iterator[tuple[float, float]]:
    match a, b:
        case Straight(), Straight():
            one, other = a.end - a.start, b.end - b.start
            size = cross(one, other)
            if abs(size) > 1e-12 * abs(one) * abs(other):
                gap = b.start - a.start
                yield _within(cross(gap, other) / size), _within(cross(gap, one) / size)
        case Straight(), Round():
            way = (a.end - a.start) / abs(a.end - a.start)
            foot = a.start + way * dot(b.center - a.start, way)
            off = abs(foot - b.center)
            for along in _half_chord(b.radius, off):
                place = foot + way * along
                yield a.nearest(place), b.towards(place - b.center)
        case Round(), Straight():
            yield from ((s, t) for t, s in _crossings(b, a))
        case Round(), Round():
            gap = b.center - a.center
            if abs(gap) < TOUCH:
                return
            out = (abs(gap) + (a.radius**2 - b.radius**2) / abs(gap)) / 2
            # Touching, the circles are this far apart where they are nearest.
            most, least = a.radius + b.radius, abs(a.radius - b.radius)
            # In this form it is exact for circles that only just overlap, too.
            square = (most - abs(gap)) * (most + abs(gap))
            square *= (abs(gap) - least) * (abs(gap) + least)
            if min(abs(most - abs(gap)), abs(least - abs(gap))) < TOUCH:
                halves = [0.0]
                out = math.copysign(a.radius, out)
            elif square < 0:
                return
            else:
                half = math.sqrt(square) / (2 * abs(gap))
                halves = [-half, half]
            way = gap / abs(gap)
            for along in halves:
                place = a.center + way * complex(out, along)
                yield a.towards(place - a.center), b.towards(place - b.center)
        case _:
            yield from _search(a, b)


def _half_chord(radius: float, off: float) -> list[float]:
    if abs(radius - off) < TOUCH:
        return [0.0]
    if off > radius:
        return []
    half = math.sqrt(radius**2 - off**2)
    return [-half, half]


def _search(a: Flat, b: Flat) -> Iterator[tuple[float, float]]:
    """Halves both until they are as good as straight, where they come close."""
    straight = TOUCH / 4
    waiting = [(0.0, 1.0, 0.0, 1.0)]
    found = 0
    while waiting:
        s0, s1, t0, t1 = waiting.pop()
        one, other = a.hull(s0, s1), b.hull(t0, t1)
        if _apart(_box(one), _box(other)) or _beside(one, other) or _beside(other, one):
            continue
        bends = a.off_straight(s0, s1), b.off_straight(t0, t1)
        if max(bends) > straight:
            middle, half = (s0 + s1) / 2, (t0 + t1) / 2
            if bends[0] > straight and bends[1] > straight:
                waiting += [
                    (*s, *t)
                    for s, t in product(
                        ((s0, middle), (middle, s1)), ((t0, half), (half, t1))
                    )
                ]
            elif bends[0] > straight:
                waiting += [(s0, middle, t0, t1), (middle, s1, t0, t1)]
            else:
                waiting += [(s0, s1, t0, half), (s0, s1, half, t1)]
            continue
        start, end = one[0], one[-1]
        first, last = other[0], other[-1]
        size = cross(end - start, last - first)
        tries: list[tuple[float, float]] = []
        if size:
            u = cross(first - start, last - first) / size
            v = cross(first - start, end - start) / size
            if -0.5 <= u <= 1.5 and -0.5 <= v <= 1.5:
                tries.append((s0 + (s1 - s0) * u, t0 + (t1 - t0) * v))
        if not tries:
            tries.append(((s0 + s1) / 2, (t0 + t1) / 2))
        found += 1
        if found > MOST_CLOSE:
            raise TooClose
        for s, t in tries:
            yield _settle(a, b, s, t)


def _settle(a: Flat, b: Flat, s: float, t: float) -> tuple[float, float]:
    """Move to where they cross, or where they are nearest if they only touch."""
    for _ in range(20):
        gap, one, other = b.at(t) - a.at(s), a.way(s), b.way(t)
        size = cross(one, other)
        if abs(size) > 1e-4 * abs(one) * abs(other):
            ds, dt = cross(gap, other) / size, cross(gap, one) / size
        elif abs(one) and abs(other):  # side by side, so only slide along
            ds, dt = dot(gap, one) / abs(one) ** 2, 0.0
            s = _within(s + ds)
            t = b.nearest(a.at(s)) if abs(ds) > 1e-12 else t
            if abs(ds) < 1e-12:
                break
            continue
        else:
            break
        s, t = _within(s + ds), _within(t + dt)
        if abs(ds) + abs(dt) < 1e-14:
            break
    return s, t


def turned(shape: Flat, t0: float, t1: float, seen_from: complex) -> float:
    """How far round `seen_from` a stretch goes, in radians. That can't be on it."""
    total = 0.0
    waiting = [(t0, t1, 0)]
    while waiting:
        low, high, depth = waiting.pop()
        points = [point - seen_from for point in shape.hull(low, high)]
        if points[0] and points[-1]:
            angles = [cmath.phase(point / points[0]) for point in points]
            if max(angles) - min(angles) < math.pi or depth > 50:
                total += angles[-1]
                continue
        elif depth > 50:
            continue
        middle = (low + high) / 2
        waiting += [(low, middle, depth + 1), (middle, high, depth + 1)]
    return total
