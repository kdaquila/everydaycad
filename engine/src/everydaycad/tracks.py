"""Curves and conics as the solver sees them: how far something is from one, and how
that changes when any point moves.

A place on a curve is no unknown of its own. For every step the place that matters is
found anew, such as the one that is nearest. That can't run off the end of a curve, and
there is nothing extra to start from. planegcs does have such an unknown, and then says
that all is well with a point far past the end.

A place is x + yi here, as in `flat.py`, whose rules for handles these are too.
"""

import cmath
import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING

import numpy as np
from numpy.typing import NDArray

from everydaycad.flat import (
    REACH,
    SIDES,
    Bent,
    Bow,
    End,
    Side,
    partner_of,
    point_of,
)
from everydaycad.format_types import (
    Arc,
    Conic,
    Curve,
    Sketch,
    SymmetryConstraint,
)
from everydaycad.projecting import pair_up
from everydaycad.relations import (
    CurveTouches,
    CurveWay,
    OnCurve,
    RunsOn,
    Segment,
    Spot,
    Toward,
    segments,
)

if TYPE_CHECKING:
    from everydaycad.equations import Layout

type Numbers = NDArray[np.float64]
type Slopes = NDArray[np.complex128]

NEAR = 1e-12
IN_LINE = {"symmetric", "smooth"}


@dataclass(frozen=True, slots=True)
class Moving:
    """A place or a way, and how it changes with each coordinate that it goes by."""

    at: complex
    by: Slopes

    def __add__(self, other: "Moving") -> "Moving":
        return Moving(self.at + other.at, self.by + other.by)

    def __sub__(self, other: "Moving") -> "Moving":
        return Moving(self.at - other.at, self.by - other.by)

    def times(self, much: complex) -> "Moving":
        return Moving(self.at * much, self.by * much)

    def unit(self) -> "Moving":
        """The same way, with a length of 1. Nothing if it has no length."""
        length = abs(self.at)
        if length < 1e-6:
            return Moving(0j, self.by * 0)
        way = self.at / length
        return Moving(way, _times(way * 1j / length, _along(way * 1j, self.by)))

    def stretched(self, other: "Moving", much: float) -> "Moving":
        """This times how long the other one is, and times `much`."""
        length = abs(other.at)
        if length < NEAR:
            return self.times(0)
        longer = _along(other.at / length, other.by)
        return Moving(
            self.at * length * much, (self.by * length + self.at * longer) * much
        )

    def mirrored(self, line: "Moving") -> "Moving":
        """Across a way with a length of 1."""
        square = line.at * line.at
        by = square * self.by.conjugate() + 2 * line.at * line.by * self.at.conjugate()
        return Moving(square * self.at.conjugate(), by)

    @property
    def angle(self) -> tuple[float, Numbers]:
        return cmath.phase(self.at), (self.by / self.at).imag


type Get = Callable[[str], Moving]


def _times(way: complex, by: Numbers) -> Slopes:
    return np.multiply(way, by, dtype=np.complex128)


def _along(way: complex, by: Slopes) -> Numbers:
    return (way.conjugate() * by).real


# Where the handles of a curve are


@dataclass(frozen=True)
class Kept:
    """A handle that stays as it is. It only turns if its curve is turned."""

    way: complex
    curve: str

    @property
    def points(self) -> tuple[str, ...]:
        return ()

    def work_out(self, get: Get, turn: Callable[[str], Moving | None]) -> Moving:
        turned = turn(self.curve)
        return turned.times(self.way) if turned else Moving(self.way, get("").by * 0)


@dataclass(frozen=True)
class Between:
    """One that goes from one point to another, as with an edge that is projected."""

    points: tuple[str, str]

    def work_out(self, get: Get, turn: Callable[[str], Moving | None]) -> Moving:
        return get(self.points[1]) - get(self.points[0])


@dataclass(frozen=True)
class Out:
    """The way that something leaves its end."""

    here: str
    there: str
    turn: complex = 1

    def work_out(self, get: Get) -> Moving:
        return (get(self.there) - get(self.here)).unit().times(self.turn)


@dataclass(frozen=True)
class InLine:
    """One that goes straight on from what is on the other side of its end."""

    length: float
    back: Out

    @property
    def points(self) -> tuple[str, ...]:
        return self.back.here, self.back.there

    def work_out(self, get: Get, turn: Callable[[str], Moving | None]) -> Moving:
        return self.back.work_out(get).times(-self.length)


@dataclass(frozen=True)
class Automatic:
    """One that is worked out, from what is on both sides of its end."""

    span: Out
    back: Out
    is_curve: bool

    @property
    def points(self) -> tuple[str, ...]:
        return self.span.here, self.span.there, self.back.there

    def work_out(self, get: Get, turn: Callable[[str], Moving | None]) -> Moving:
        back = self.back.work_out(get)
        way = self.span.work_out(get) - back if self.is_curve else back.times(-1)
        whole = get(self.span.there) - get(self.span.here)
        return way.unit().stretched(whole, REACH)


@dataclass(frozen=True)
class Image:
    """The mirror image of another one."""

    of: "Handle"
    line: Segment

    @property
    def points(self) -> tuple[str, ...]:
        return *self.of.points, *self.line

    def work_out(self, get: Get, turn: Callable[[str], Moving | None]) -> Moving:
        line = (get(self.line[1]) - get(self.line[0])).unit()
        return self.of.work_out(get, turn).mirrored(line)


type Handle = Kept | Between | InLine | Automatic | Image


@dataclass(frozen=True)
class Track:
    """A curve, or a conic if it has a corner."""

    id: str
    start: str
    end: str
    corner: str | None = None
    weight: float = 1
    handles: tuple[Handle, ...] = ()

    @property
    def points(self) -> list[str]:
        """Every point that its shape goes by."""
        near = [self.start, self.end] + ([self.corner] if self.corner else [])
        near += [point for handle in self.handles for point in handle.points]
        return list(dict.fromkeys(near))

    def poles(self, get: Get, turn: Callable[[str], Moving | None]) -> list[Moving]:
        start, end = get(self.start), get(self.end)
        if self.corner:
            return [start, get(self.corner), end]
        first, last = (it.work_out(get, turn) for it in self.handles)
        return [start, start + first, end + last, end]


def track_of(sketch: Sketch, places: dict[str, Spot], id: str, rho: float) -> Track:
    """`rho` only counts for a conic."""
    shape = next(it for it in sketch.shapes if it.id == id)
    if isinstance(shape, Conic):
        weight = rho / (1 - rho)
        return Track(id, shape.start, shape.end, shape.corner, weight)
    assert isinstance(shape, Curve)
    at = {id: complex(*spot) for id, spot in places.items()}
    finder = _Handles(sketch, places, at)
    handles = tuple(finder.of((shape, side), ()) for side in SIDES)
    return Track(id, shape.start, shape.end, handles=handles)


class _Handles:
    def __init__(
        self, sketch: Sketch, spots: dict[str, Spot], at: dict[str, complex]
    ) -> None:
        self._sketch, self._spots, self._at = sketch, spots, at
        self._types = {point.id: point.type for point in sketch.points}
        self._shapes = {shape.id: shape for shape in sketch.shapes}

    def of(self, end: End, seen: tuple[str, ...]) -> Handle:
        curve, side = end
        assert isinstance(curve, Curve)
        for rule in self._sketch.constraints:
            if rule.kind == "projected" and rule.items[0] == curve.id:
                if edge := self._of_edge(curve, side, rule.items[1]):
                    return edge
            elif (
                isinstance(rule, SymmetryConstraint)
                and rule.items[1] == curve.id
                and rule.items[0] not in (*seen, curve.id)
                and (image := self._image(end, rule, (*seen, curve.id)))
            ):
                return image
        own = curve.start_handle if side == "start" else curve.end_handle
        partner = partner_of(self._sketch, end)
        type = self._types.get(point_of(end))
        if own is None:
            if type != "automatic" or partner is None:
                return Kept(0j, curve.id)
            span = Out(point_of(end), curve.end if side == "start" else curve.start)
            return Automatic(span, self._out(partner), isinstance(partner[0], Curve))
        if type in IN_LINE and partner and not isinstance(partner[0], Curve):
            return InLine(abs(complex(*own)), self._out(partner))
        return Kept(complex(*own), curve.id)

    def _out(self, end: End) -> Out:
        shape, side = end
        here = point_of(end)
        far = shape.end if side == "start" else shape.start
        if isinstance(shape, Arc):
            return Out(here, shape.center, -1j if side == "start" else 1j)
        if isinstance(shape, Conic) and self._at[shape.corner] != self._at[here]:
            return Out(here, shape.corner)
        return Out(here, far)

    def _of_edge(self, curve: Curve, side: Side, edge: str) -> Handle | None:
        pairs = pair_up(curve, edge, self._spots)
        if not pairs:
            return None
        there = pairs[0 if side == "start" else 1][1]
        name, _, number = there.rpartition("|")
        return Between((there, f"{name}|{1 if number == '0' else 2}"))

    def _image(
        self, end: End, rule: SymmetryConstraint, seen: tuple[str, ...]
    ) -> Handle | None:
        curve, side = end
        first = self._shapes.get(rule.items[0])
        line = segments(self._sketch).get(rule.about)
        if not isinstance(first, Curve) or line is None:
            return None
        a, b = (self._at[id] for id in line)
        if abs(b - a) < 1e-6:
            return None
        way = (b - a) / abs(b - a)
        image = a + way * way * (self._at[first.start] - a).conjugate()
        start, stop = self._at[curve.start], self._at[curve.end]
        is_crossed = abs(image - stop) < abs(image - start)
        other: Side = side if not is_crossed else "end" if side == "start" else "start"
        return Image(self.of((first, other), seen), line)


# The sums


@dataclass(frozen=True)
class _Spot:
    """A place along a curve: how much each pole counts there, and how fast that
    changes, and how fast that does."""

    parts: Numbers
    first: Numbers
    second: Numbers


class _Curve:
    """One curve as it is right now."""

    def __init__(self, track: Track, poles: list[Moving]) -> None:
        self.at = np.array([pole.at for pole in poles])
        self.by = np.array([pole.by for pole in poles])
        self._weights = np.array([1, track.weight, 1] if track.corner else [1.0] * 4)
        spots = [pole.at for pole in poles]
        self.shape: Bent | Bow = (
            Bow(spots[0], spots[1], spots[2], track.weight)
            if track.corner
            else Bent((spots[0], spots[1], spots[2], spots[3]))
        )

    def spot(self, t: float) -> _Spot:
        u = 1 - t
        if len(self.at) == 3:
            plain = np.array([u * u, 2 * u * t, t * t])
            first = np.array([-2 * u, 2 - 4 * t, 2 * t])
            second = np.array([2.0, -4, 2])
        else:
            plain = np.array([u**3, 3 * u * u * t, 3 * u * t * t, t**3])
            first = np.array(
                [-3 * u * u, 3 * u * (u - 2 * t), 3 * t * (2 * u - t), 3 * t * t]
            )
            second = np.array([6 * u, 6 * (t - 2 * u), 6 * (u - 2 * t), 6 * t])
        if len(self.at) == 4:  # All of them count the same.
            return _Spot(plain, first, second)
        plain, first, second = (it * self._weights for it in (plain, first, second))
        whole, faster, fastest = plain.sum(), first.sum(), second.sum()
        parts = plain / whole
        slope = (first - parts * faster) / whole
        bend = (second - 2 * slope * faster - parts * fastest) / whole
        return _Spot(parts, slope, bend)

    def mix(self, parts: Numbers) -> Moving:
        return Moving(complex(parts @ self.at), parts @ self.by)

    def size(self) -> float:
        return float(np.abs(self.at - self.at[0]).max())

    def heading(self, t: float) -> Moving:
        """The way it goes there, as t grows. A curve can start without a handle."""
        way = self.mix(self.spot(t).first)
        if abs(way.at) > 1e-9 * self.size():
            return way
        poles = [Moving(complex(a), b) for a, b in zip(self.at, self.by, strict=True)]
        gaps = (
            [pole - poles[0] for pole in poles[1:]]
            if t < 0.5
            else [poles[-1] - pole for pole in poles[-2::-1]]
        )
        return next((it for it in gaps if abs(it.at) > 1e-9 * self.size()), gaps[-1])

    def foot(self, place: complex) -> float:
        """Where it is nearest to a place."""
        return self._refined(self.shape.nearest(place), place)

    def _refined(self, t: float, place: complex) -> float:
        for _ in range(2):
            if not 0 < t < 1:
                break
            spot = self.spot(t)
            gap, way = complex(spot.parts @ self.at) - place, spot.first @ self.at
            bend = abs(way) ** 2 + (gap.conjugate() * (spot.second @ self.at)).real
            if abs(bend) < 1e-9 * abs(way) ** 2:
                break
            next = t - (gap.conjugate() * way).real / bend
            if not 0 <= next <= 1:
                break
            t = float(next)
        return t

    def feet(self, place: complex) -> list[float]:
        """Every place where it goes straight past this one."""
        found = [it.real for it in self.shape.feet(place) if abs(it.imag) < 1e-9]
        return [self._refined(t, place) for t in map(_clean, found) if 0 <= t <= 1]

    def turns(self, way: complex) -> list[float]:
        """Every place where it runs this way."""
        return [t for t in map(_clean, self.shape.turns(way)) if 0 <= t <= 1]

    def way_at(self, place: Moving) -> Moving:
        """The way it goes where it is nearest to a place. That slides along when the
        place or the curve moves."""
        t = self.foot(place.at)
        way = self.heading(t)
        if not 0 < t < 1:
            return way
        spot = self.spot(t)
        gap = self.mix(spot.parts) - place
        bend = complex(spot.second @ self.at)
        speed = abs(way.at) ** 2 + (gap.at.conjugate() * bend).real
        if abs(speed) < 1e-9 * abs(way.at) ** 2:
            return way
        slides = -(_along(way.at, gap.by) + _along(gap.at, way.by)) / speed
        return Moving(way.at, way.by + bend * slides)


def _clean(t: float) -> float:
    """Rounding can put what is right at an end a little past it."""
    return 0.0 if abs(t) < NEAR else 1.0 if abs(t - 1) < NEAR else t


type Row = tuple[float, Numbers]
type CurveRule = OnCurve | CurveTouches | RunsOn


HARDLY = 2e-9  # mm, more than solving leaves. It mustn't fix something to its end


class Sum:
    """One relation with a curve, as one equation or two.

    The first is about the curve as if it went on past its ends. The second is met
    anywhere between those, and says how far past one something is.
    """

    def __init__(
        self,
        rule: CurveRule,
        layout: "Layout",
        turning: frozenset[str],
        weight: float,
    ) -> None:
        self._rule, self._centers, self._weight = rule, layout.centers, weight
        points, radii = layout.points, layout.radii
        ids = _points_in(rule, layout.centers)
        self._first = {id: 2 * n for n, id in enumerate(ids)}
        self.at = [n for id in ids for n in (points[id], points[id] + 1)]
        self._radius = self._turn = 0
        if isinstance(rule, CurveTouches) and isinstance(rule.other, str):
            self._radius = len(self.at)
            self.at.append(radii[rule.other])
        self._turning = turning
        if turning:
            self._turn = len(self.at)
            self.at.append(layout.turn)
        self.count = 1 if isinstance(rule, RunsOn) else 2
        self._last: tuple[bytes, int | None, list[Row]] | None = None

    def work_out(self, q: Numbers, end: int | None = None) -> list[Row]:
        """How far off each equation is, and its slopes. The last answer is remembered,
        as each step of a drag asks a few times about the same places.

        With an end, 0 or 1, it is held right there instead of anywhere along the curve.
        """
        here, last = q.tobytes(), self._last
        if last is None or last[:2] != (here, end):
            self._last = last = here, end, self._work_out(q, end)
        return last[2]

    def nearest_end(self, q: Numbers) -> int:
        def off(end: int) -> float:
            return sum(abs(error) for error, _ in self.work_out(q, end))

        return min((0, 1), key=off)

    def _work_out(self, q: Numbers, end: int | None) -> list[Row]:
        nothing = np.zeros(len(self.at), dtype=np.complex128)

        def get(id: str) -> Moving:
            if not id:
                return Moving(0j, nothing)
            first = self._first[id]
            by = nothing.copy()
            by[first], by[first + 1] = 1, 1j
            return Moving(complex(q[first], q[first + 1]), by)

        def turn(curve: str) -> Moving | None:
            if curve not in self._turning:
                return None
            way = cmath.rect(1, q[self._turn])
            by = nothing.copy()
            by[self._turn] = way * 1j
            return Moving(way, by)

        def curve(track: Track) -> _Curve:
            return _Curve(track, track.poles(get, turn))

        match self._rule:
            case OnCurve(point, track):
                return self._on(get(point), curve(track), end)
            case CurveTouches(track, other):
                if not isinstance(other, str):
                    return self._line(curve(track), get(other[0]), get(other[1]), end)
                by_radius = np.zeros(len(self.at))
                by_radius[self._radius] = 1
                center, radius = get(self._centers[other]), float(q[self._radius])
                return self._round(curve(track), center, radius, by_radius, end)
            case RunsOn(a, b, angle):
                ways = [self._way(it, get, curve) for it in (a, b)]
                return [self._turned(ways[0], ways[1], angle, math.tau)]

    def _way(
        self, way: Toward | CurveWay, get: Get, curve: Callable[[Track], _Curve]
    ) -> Moving:
        match way:
            case Toward(a, b):
                return get(b) - get(a)
            case CurveWay(track, point, None):
                return curve(track).way_at(get(point))
            case CurveWay(track, _, side):
                return curve(track).heading(0 if side == "start" else 1)

    def _on(self, point: Moving, curve: _Curve, end: int | None) -> list[Row]:
        t = curve.foot(point.at) if end is None else end
        gap = point - curve.mix(curve.spot(t).parts)
        way = curve.heading(t).at
        way /= abs(way) or 1
        beside = _dot(way * 1j, gap)
        if end is not None:
            return [beside, _dot(way, gap)]
        past = (0.0, beside[1] * 0)
        if t in (0, 1):
            off = _dot(way, gap)
            if off[0] * (1 if t == 1 else -1) > HARDLY:
                past = off
        return [beside, past]

    def _line(self, curve: _Curve, a: Moving, b: Moving, end: int | None) -> list[Row]:
        way = (b - a).unit()
        side = way.times(1j)

        def off(t: float) -> Row:
            gap = curve.mix(curve.spot(t).parts) - a
            size, by = _dot(side.at, gap)
            return size, by + _along(gap.at, side.by)

        return self._touch(curve, curve.turns(way.at), off, lambda _: way, end)

    def _round(
        self,
        curve: _Curve,
        center: Moving,
        radius: float,
        by_radius: Numbers,
        end: int | None,
    ) -> list[Row]:
        def out(t: float) -> Moving:
            return curve.mix(curve.spot(t).parts) - center

        def off(t: float) -> Row:
            gap = out(t)
            length = abs(gap.at)
            return length - radius, _along(gap.at / (length or 1), gap.by) - by_radius

        feet = curve.feet(center.at)
        return self._touch(curve, feet, off, lambda t: out(t).times(1j), end)

    def _touch(
        self,
        curve: _Curve,
        places: Sequence[float],
        off: Callable[[float], Row],
        way: Callable[[float], Moving],
        end: int | None,
    ) -> list[Row]:
        """Where they come nearest to touching. If they only would past an end, they are
        brought together there, and turned until they touch."""
        if places and end is None:
            first = min((off(t) for t in places), key=lambda it: abs(it[0]))
            return [first, (0.0, first[1] * 0)]
        ends = [
            [off(t), self._turned(way(t), curve.heading(t), 0, math.pi)] for t in (0, 1)
        ]
        if end is not None:
            return ends[end]
        return min(ends, key=lambda rows: abs(rows[0][0]) + abs(rows[1][0]))

    def _turned(self, a: Moving, b: Moving, angle: float, whole: float) -> Row:
        if not a.at or not b.at:
            return 0.0, np.zeros(len(self.at))
        (from_a, by_a), (from_b, by_b) = a.angle, b.angle
        off = math.remainder(from_b - from_a - angle, whole)
        return off * self._weight, (by_b - by_a) * self._weight


def _dot(way: complex, gap: Moving) -> Row:
    return (way.conjugate() * gap.at).real, _along(way, gap.by)


def _plain(at: complex) -> Moving:
    return Moving(at, np.zeros(1, dtype=np.complex128))


def _as_it_is(track: Track, spots: dict[str, Spot]) -> _Curve:
    def get(id: str) -> Moving:
        return _plain(complex(*spots[id]) if id else 0j)

    return _Curve(track, track.poles(get, lambda _: None))


def along(track: Track, spots: dict[str, Spot], count: int) -> list[complex]:
    """Places along a curve, from its start to its end."""
    shape = _as_it_is(track, spots).shape
    return [shape.at(n / count) for n in range(count + 1)]


def middle_of(track: Track, spots: dict[str, Spot]) -> Spot:
    """A place halfway along a curve."""
    at = _as_it_is(track, spots).shape.at(0.5)
    return at.real, at.imag


def angle_of(way: Toward | CurveWay, spots: dict[str, Spot]) -> float:
    """Which way that is now, in radians."""
    if isinstance(way, Toward):
        (ax, ay), (bx, by) = spots[way.a], spots[way.b]
        return math.atan2(by - ay, bx - ax)
    curve = _as_it_is(way.curve, spots)
    if way.side:
        return cmath.phase(curve.heading(0 if way.side == "start" else 1).at)
    return cmath.phase(curve.way_at(_plain(complex(*spots[way.point]))).at)


def sizes_of(rule: CurveRule, at: dict[str, complex]) -> list[float]:
    """How long the things in it are. That makes mm of an angle between them."""

    def length(a: str, b: str) -> float:
        return abs(at[b] - at[a])

    def size(track: Track) -> float:
        spots = [at[id] for id in (track.start, track.end, track.corner) if id]
        reach = max(abs(it - spots[0]) for it in spots)
        kept = [abs(it.way) for it in track.handles if isinstance(it, Kept)]
        return max(reach, *kept, 0)

    match rule:
        case OnCurve(_, track):
            return [size(track)]
        case CurveTouches(track, other):
            sizes = [] if isinstance(other, str) else [length(*other)]
            return [size(track), *sizes]
        case RunsOn(a, b):
            return [
                length(it.a, it.b) if isinstance(it, Toward) else size(it.curve)
                for it in (a, b)
            ]


def _points_in(rule: CurveRule, centers: dict[str, str]) -> list[str]:
    match rule:
        case OnCurve(point, track):
            ids = [point, *track.points]
        case CurveTouches(track, other):
            mine = [centers[other]] if isinstance(other, str) else other
            ids = [*mine, *track.points]
        case RunsOn(a, b):
            ids = [id for way in (a, b) for id in way.points]
    return list(dict.fromkeys(ids))
