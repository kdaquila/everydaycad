"""Turns a sketch's constraints and dimensions into a few basic relations.

planegcs and our own equations both work from these, so they can't disagree about what a
constraint means. Whatever isn't covered is refused by name, never skipped, because a
part built from a half-solved sketch looks right and isn't.
"""

import math
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field
from itertools import pairwise
from typing import TYPE_CHECKING, Literal

from everydaycad.format import LEAST_RHO, SKETCH_AXES, WHOLE
from everydaycad.format_types import (
    Arc,
    Circle,
    Conic,
    Constraint,
    Curve,
    Dimension,
    Line,
    PairConstraint,
    PolygonConstraint,
    Shape,
    Sketch,
    SymmetryConstraint,
)
from everydaycad.formulas import FormulaError, Formulas
from everydaycad.projecting import NOT_ALIKE, pair_up

if TYPE_CHECKING:
    from everydaycad.tracks import Track

type Spot = tuple[float, float]
type Segment = tuple[str, str]
"""Two points."""

ORIGIN = "origin"

FAR = 1000.0
"""How far along an axis its second point is, in mm. That is longer than most lines, so
an angle to it counts for as much as the line is long."""
AXIS_ENDS: dict[str, Spot] = {"x-axis|end": (FAR, 0.0), "y-axis|end": (0.0, FAR)}
"""An axis goes from the origin through one of these. No id in a file has a |."""
HARDLY = 0.1
"""How much of the way that a side goes has to be left, seen along the shortest way to
a line. Less than that is within 6 degrees of running along it."""
AXES: dict[str, Segment] = {
    axis: (ORIGIN, f"{axis}|end") for axis in sorted(SKETCH_AXES)
}
"""The sketch's own axes, as lines."""
ACROSS: dict[Segment, Literal[0, 1]] = {AXES["x-axis"]: 1, AXES["y-axis"]: 0}
"""Which coordinate says how far something is from an axis: y for the x axis."""


def is_fixed(id: str) -> bool:
    """Whether nothing can move this: the origin and the axes, and whatever is outside
    the sketch."""
    return id == ORIGIN or id in AXES or id in AXIS_ENDS or "/" in id


def toward(id: str) -> str:
    """What the way that this dimension or tangent goes from what is outside is called.
    It is a point, as seen from the origin. `outside.py` puts it in."""
    return f"{id}/toward"


class SketchError(ValueError):
    """A sketch that can't be solved, with the reason in plain words."""

    def __init__(
        self, message: str, clashing: list[str] | None = None, plain: str = ""
    ) -> None:
        super().__init__(message)
        self.clashing = clashing or []
        """The constraints and dimensions that can't all be true at once."""
        self.plain = plain or message
        """The same without places in the file, for the page, which has none."""


@dataclass(frozen=True)
class Gap:
    """How much further along x (0) or y (1) the second point is than the first."""

    axis: Literal[0, 1]
    a: str
    b: str
    size: float


@dataclass(frozen=True)
class Apart:
    a: str
    b: str
    size: float


@dataclass(frozen=True)
class Beside:
    """How far a point is from a line: more than 0 on its left, less on its right."""

    point: str
    line: Segment
    size: float


@dataclass(frozen=True)
class OnCircle:
    point: str
    circle: str


@dataclass(frozen=True)
class Middle:
    point: str
    line: Segment


@dataclass(frozen=True)
class SameLength:
    a: Segment
    b: Segment


@dataclass(frozen=True)
class Turned:
    """The angle from one line to another, in radians, counter-clockwise."""

    a: Segment
    b: Segment
    angle: float
    either_way: bool = False
    """Whether the second line may just as well point the other way."""


@dataclass(frozen=True)
class Mirrored:
    a: str
    b: str
    line: Segment


@dataclass(frozen=True)
class Radius:
    circle: str
    size: float


@dataclass(frozen=True)
class SameRadius:
    a: str
    b: str


@dataclass(frozen=True)
class LineTouches:
    circle: str
    line: Segment
    side: Literal[-1, 1]
    """1 if the center is on the line's left."""


@dataclass(frozen=True)
class CirclesTouch:
    a: str
    b: str
    signs: tuple[Literal[-1, 1], Literal[-1, 1]]
    """The centers are this many times each radius apart: 1, 1 when side by side."""


@dataclass(frozen=True)
class Held:
    """The points of a drawing, which keep their places next to each other."""

    points: dict[str, Spot]
    """Where the file has them. Only how they lie next to each other counts."""
    radii: dict[str, float]


@dataclass(frozen=True)
class OnCurve:
    """On a curve or conic, and never past its ends."""

    point: str
    curve: "Track"


@dataclass(frozen=True)
class CurveTouches:
    """A line, circle or arc that a curve or conic touches along its length."""

    curve: "Track"
    other: Segment | str


@dataclass(frozen=True)
class Toward:
    """The way from one point to another."""

    a: str
    b: str

    @property
    def points(self) -> list[str]:
        return [self.a, self.b]


@dataclass(frozen=True)
class CurveWay:
    """The way that a curve or conic goes at a point on it."""

    curve: "Track"
    point: str
    side: Literal["start", "end"] | None = None
    """If the point is one of its ends."""

    @property
    def points(self) -> list[str]:
        return [self.point, *self.curve.points]


@dataclass(frozen=True)
class RunsOn:
    """The angle from one way to another, at a point where a curve meets something."""

    a: Toward | CurveWay
    b: Toward | CurveWay
    angle: float


type Relation = (
    Held
    | Gap
    | Apart
    | Beside
    | OnCircle
    | Middle
    | SameLength
    | Turned
    | Mirrored
    | Radius
    | SameRadius
    | LineTouches
    | CirclesTouch
    | OnCurve
    | CurveTouches
    | RunsOn
)


@dataclass(frozen=True)
class Place:
    """Where everything in a sketch is."""

    points: dict[str, Spot]
    radii: dict[str, float]
    rhos: dict[str, float] = field(default_factory=dict[str, float])
    """What the rho of each conic comes to. Solving doesn't change that."""


def inside(place: Place) -> Place:
    """Only what belongs to the sketch itself."""
    return Place(
        {id: at for id, at in place.points.items() if not is_fixed(id)},
        {id: radius for id, radius in place.radii.items() if not is_fixed(id)},
        place.rhos,
    )


def drawn(sketch: Sketch) -> Place:
    """The places written in the file, which is where solving starts from."""
    points = {ORIGIN: (0.0, 0.0)} | AXIS_ENDS
    points |= {point.id: point.at for point in sketch.points}
    radii: dict[str, float] = {}
    for shape in sketch.shapes:
        if isinstance(shape, Circle):
            radii[shape.id] = shape.radius
        elif isinstance(shape, Arc):
            center = points[shape.center]
            ends = (math.dist(center, points[id]) for id in (shape.start, shape.end))
            radii[shape.id] = sum(ends) / 2
    return Place(points, radii)


def rho_in(conic: Conic, formulas: Formulas) -> float:
    try:
        rho = formulas.number(conic.rho)
    except FormulaError as error:
        raise SketchError(f"The rho of {conic.id}: {error}") from error
    if not LEAST_RHO <= rho <= 1 - LEAST_RHO:
        message = f"The rho of {conic.id} has to be from 0.01 to 0.99, and is {rho:g}."
        raise SketchError(message)
    return rho


def rhos_of(sketch: Sketch, formulas: Formulas) -> dict[str, float]:
    conics = (shape for shape in sketch.shapes if isinstance(shape, Conic))
    return {conic.id: rho_in(conic, formulas) for conic in conics}


def centers(sketch: Sketch) -> dict[str, str]:
    """The center point of each circle and arc."""
    round = (shape for shape in sketch.shapes if isinstance(shape, Circle | Arc))
    return {shape.id: shape.center for shape in round}


def segments(sketch: Sketch) -> dict[str, Segment]:
    """The two points of each line, and of the axes."""
    lines = (shape for shape in sketch.shapes if isinstance(shape, Line))
    return AXES | {line.id: (line.start, line.end) for line in lines}


ENDS = ("start", "end", "center", "corner")


def points_of(shape: Shape) -> list[str]:
    """Every point that a shape is drawn with."""
    return [getattr(shape, end) for end in ENDS if hasattr(shape, end)]


def with_drawings(sketch: Sketch, items: Iterable[str]) -> list[str]:
    """These points and shapes, and all of each drawing that any of them belongs to, as
    that goes along."""
    items = list(dict.fromkeys(items))
    held = [shape for shape in sketch.shapes if shape.drawing is not None]
    mine = {*items}
    touched: set[str | None] = set()
    while True:
        more = {
            shape.drawing
            for shape in held
            if shape.id in mine or not mine.isdisjoint(points_of(shape))
        }
        if more == touched:
            break
        # Two drawings can have a point together, and then the other one goes along.
        touched = more
        for shape in held:
            if shape.drawing in touched:
                mine.update((shape.id, *points_of(shape)))
    rest = [shape.id for shape in held if shape.drawing in touched]
    return list(dict.fromkeys([*items, *rest]))


def drawings(sketch: Sketch) -> list[Held]:
    """Every drawing that is held as one piece."""
    shapes: dict[str, list[Shape]] = {}
    for shape in sketch.shapes:
        if shape.drawing is not None:
            shapes.setdefault(shape.drawing, []).append(shape)
    if not shapes:
        return []
    place = drawn(sketch)
    held: list[Held] = []
    for mine in shapes.values():
        points = {id: place.points[id] for shape in mine for id in points_of(shape)}
        radii = {it.id: place.radii[it.id] for it in mine if it.id in place.radii}
        held.append(Held(points, radii))
    return held


def ids_in(relation: Relation) -> set[str]:
    """Every point, circle and arc that a relation is about, but not the centers."""
    match relation:
        case Held(points, radii):
            return {*points, *radii}
        case Gap(_, a, b) | Apart(a, b) | SameRadius(a, b) | CirclesTouch(a, b):
            return {a, b}
        case Beside(point, line) | Middle(point, line):
            return {point, *line}
        case OnCircle(point, circle):
            return {point, circle}
        case SameLength(a, b) | Turned(a, b):
            return {*a, *b}
        case Mirrored(a, b, line):
            return {a, b, *line}
        case Radius(circle):
            return {circle}
        case LineTouches(circle, line):
            return {circle, *line}
        case OnCurve(point, curve):
            return {point, *curve.points}
        case CurveTouches(curve, other):
            mine = [other] if isinstance(other, str) else other
            return {*mine, *curve.points}
        case RunsOn(a, b):
            return {*a.points, *b.points}


def relations(
    sketch: Sketch, formulas: Formulas, place: Place
) -> list[tuple[str, Relation]]:
    """Every relation, with the id of the constraint, dimension or arc it comes from.
    A drawing has none.

    `place` decides which side things are on, wherever a constraint leaves that open.
    What is all about one drawing is in `settled`, as solving changes nothing about it.
    """
    held = drawings(sketch)
    inside = [ids_in(it) for it in held]
    rules = _Reader(sketch, formulas, place).read()
    return [("", it) for it in held] + [
        (id, rule)
        for id, rule in rules
        if not any(mine.issuperset(ids_in(rule)) for mine in inside)
    ]


def settled(sketch: Sketch, formulas: Formulas) -> list[tuple[str, Relation]]:
    """The relations that are all about one drawing. They are true or not, however
    that moves."""
    inside = [ids_in(it) for it in drawings(sketch)]
    if not inside:
        return []
    rules = _Reader(sketch, formulas, drawn(sketch)).read()
    arcs = {shape.id for shape in sketch.shapes if isinstance(shape, Arc)}
    return [
        (id, rule)
        for id, rule in rules
        if id not in arcs and any(mine.issuperset(ids_in(rule)) for mine in inside)
    ]


class _Reader:
    def __init__(self, sketch: Sketch, formulas: Formulas, place: Place) -> None:
        self._sketch = sketch
        self._formulas = formulas
        self._place = place
        self._lines = segments(sketch)
        self._centers = centers(sketch)
        curves = (shape for shape in sketch.shapes if isinstance(shape, Curve))
        self._curves = {curve.id: (curve.start, curve.end) for curve in curves}
        self._conics = {it.id: it for it in sketch.shapes if isinstance(it, Conic)}
        self._tracks: dict[str, Track] = {}
        self._level: dict[frozenset[str], Literal[0, 1]] = {}
        self._same = {id: id for id in place.points}
        for rule in sketch.constraints:
            if rule.kind == "coincident" and all(i in place.points for i in rule.items):
                a, b = (self._first(id) for id in rule.items)
                self._same[a] = b
        self._on = self._points_on_shapes()

    def _first(self, point: str) -> str:
        """The same answer for all points that are held together."""
        while self._same[point] != point:
            point = self._same[point]
        return point

    def _points_on_shapes(self) -> dict[str, dict[str, str]]:
        on: dict[str, dict[str, str]] = {}

        def add(shape: str, point: str) -> None:
            on.setdefault(shape, {})[self._first(point)] = point

        for axis in AXES:
            add(axis, ORIGIN)
        for shape in self._sketch.shapes:
            if not isinstance(shape, Circle):
                add(shape.id, shape.start)
                add(shape.id, shape.end)
        for rule in self._sketch.constraints:
            if rule.kind in {"coincident", "midpoint"}:
                for point, shape in (rule.items[:2], rule.items[1::-1]):
                    if point in self._place.points and shape not in self._place.points:
                        add(shape, point)
        return on

    def read(self) -> Iterator[tuple[str, Relation]]:
        for shape in self._sketch.shapes:
            if isinstance(shape, Arc):
                yield shape.id, OnCircle(shape.start, shape.id)
                yield shape.id, OnCircle(shape.end, shape.id)
        for constraint in self._sketch.constraints:
            for relation in self._constraint(constraint):
                yield constraint.id, relation
        for dimension in self._sketch.dimensions:
            try:
                for relation in self._dimension(dimension):
                    yield dimension.id, relation
            except FormulaError as error:
                raise SketchError(f"{dimension.id}: {error}") from error

    def _pair(self, items: list[str]) -> Segment | None:
        """The two points of a line, or two points."""
        if len(items) == 1 and items[0] in self._lines:
            return self._lines[items[0]]
        if len(items) == 2 and all(item in self._place.points for item in items):
            return items[0], items[1]
        return None

    def _sorted(
        self, items: list[str]
    ) -> tuple[list[str], list[str], list[Segment], list[str]]:
        """Points, lines, the ends of those lines, and circles or arcs."""
        points = [id for id in items if id in self._place.points]
        lines = [id for id in items if id in self._lines]
        rounds = [id for id in items if id in self._centers]
        return points, lines, [self._lines[id] for id in lines], rounds

    # Constraints

    def _constraint(self, rule: Constraint) -> Iterator[Relation]:
        if isinstance(rule, PolygonConstraint):
            yield from self._regular(rule)
            return
        items = list(rule.items)
        if isinstance(rule, PairConstraint):
            self._check_touch(rule)
        if rule.kind == "projected":
            yield from self._project(rule)
            return
        if isinstance(rule, SymmetryConstraint) and self._curves.keys() >= {*items}:
            # What follows their handles is in `mirroring.py`.
            if rule.about not in self._lines:
                raise _not_yet(rule)
            ends = [self._curves[id] for id in items]
            yield from self._mirror([], ends, [], self._lines[rule.about])
            return
        if isinstance(rule, SymmetryConstraint) and self._conics.keys() >= {*items}:
            if rule.about not in self._lines:
                raise _not_yet(rule)
            line = self._lines[rule.about]
            a, b = (self._conics[id] for id in items)
            pairs = [(a.start, a.end), (b.start, b.end)]
            yield from self._mirror([], pairs, [], line)
            yield from self._mirror([a.corner, b.corner], [], [], line)
            return
        if rule.kind in {"horizontal", "vertical"} and (pair := self._pair(items)):
            along: Literal[0, 1] = 0 if rule.kind == "horizontal" else 1
            self._level[frozenset(pair)] = along
            yield Gap(1 if along == 0 else 0, *pair, 0)
            return
        if any(self._is_bent(id) for id in items):
            yield from self._with_curve(rule)
            return
        points, lines, ends, rounds = self._sorted(items)
        if len(points) + len(lines) + len(rounds) < len(items):
            raise _not_yet(rule)
        if isinstance(rule, SymmetryConstraint):
            if rule.about not in self._lines:
                raise _not_yet(rule)
            yield from self._mirror(points, ends, rounds, self._lines[rule.about])
            return
        match rule.kind, points, ends, rounds:
            case "coincident", [a, b], [], []:
                yield from _together(a, b)
            case "coincident", [a], [line], []:
                yield _beside(a, line, 0)
            case "coincident", [a], [], [circle]:
                yield OnCircle(a, circle)
            case "coincident", [], [], [a, b]:
                yield from _together(self._centers[a], self._centers[b])
            case "coincident", [], [a, b], []:
                a, b = _axis_first(a, b)
                yield from (_beside(point, a, 0) for point in b)
            case "midpoint", [a], [line], []:
                yield Middle(a, line)
            case "equal", [], [a, b], []:
                yield SameLength(a, b)
            case "equal", [], [], [a, b]:
                yield SameRadius(a, b)
            case "parallel", [], [a, b], []:
                yield self._parallel(a, b)
            case "perpendicular", [], [a, b], []:
                a, b = _axis_first(a, b)
                if a in ACROSS:
                    yield self._keep_level(1 if ACROSS[a] == 0 else 0, b)
                else:
                    yield Turned(a, b, math.pi / 2, either_way=True)
            case "tangent", [], [line], [circle]:
                yield self._line_touches(rule, lines[0], line, circle)
            case "tangent", [], [], [a, b]:
                yield self._circles_touch(rule, a, b)
            case _:
                raise _not_yet(rule)

    # Curves and conics

    def _is_bent(self, id: str) -> bool:
        return id in self._curves or id in self._conics

    def _track(self, id: str) -> "Track":
        # Those need `flat.py`, which needs this.
        from everydaycad.tracks import track_of

        if id not in self._tracks:
            conic = self._conics.get(id)
            rho = rho_in(conic, self._formulas) if conic else 0
            self._tracks[id] = track_of(self._sketch, self._place.points, id, rho)
        return self._tracks[id]

    def _with_curve(self, rule: Constraint) -> Iterator[Relation]:
        a, b = rule.items
        if rule.kind == "coincident":
            if self._is_bent(a):
                a, b = b, a
            if a not in self._place.points:
                raise _not_yet(rule)
            yield OnCurve(a, self._track(b))
        elif rule.kind != "tangent":
            raise _not_yet(rule)
        elif point := self._meeting(a, b):
            yield self._run_on(a, b, point)
        elif self._is_bent(a) and self._is_bent(b):
            message = (
                "Two curves can only be tangent where they meet. Join their ends "
                "first, or put an end of one on the other."
            )
            raise SketchError(f"{rule.id}: {message}", plain=message)
        else:
            if self._is_bent(b):
                a, b = b, a
            yield CurveTouches(self._track(a), self._lines.get(b, b))

    def _run_on(self, a: str, b: str, point: str) -> Relation:
        """Where two things meet, they go the same way."""
        (one, turn_a, side_a), (other, turn_b, side_b) = (
            self._way(id, point) for id in (a, b)
        )
        angle = turn_a - turn_b
        if side_a and side_b:  # One goes on where the other ends.
            angle += math.pi if side_a == side_b else 0
        elif math.cos(self._angle(other) - self._angle(one) - angle) < 0:
            angle += math.pi
        if isinstance(one, Toward) and isinstance(other, Toward):
            return Turned((one.a, one.b), (other.a, other.b), angle)
        return RunsOn(one, other, angle)

    def _way(
        self, id: str, point: str
    ) -> tuple[Toward | CurveWay, float, Literal["start", "end"] | None]:
        """How something goes at a point on it: a way, how far that has to turn for it,
        and which end the point is, if any."""
        shape = next((it for it in self._sketch.shapes if it.id == id), None)
        side: Literal["start", "end"] | None = None
        if shape is not None and not isinstance(shape, Circle):
            first = self._first(point)
            if first == self._first(shape.start):
                side = "start"
            elif first == self._first(shape.end):
                side = "end"
        if id in self._lines:
            return Toward(*self._lines[id]), 0, side
        if id in self._centers:
            return Toward(self._centers[id], point), math.pi / 2, side
        if isinstance(shape, Conic) and side:
            ends = (shape.start, shape.corner), (shape.corner, shape.end)
            a, b = ends[0 if side == "start" else 1]
            if self._place.points[a] != self._place.points[b]:
                return Toward(a, b), 0, side
        return CurveWay(self._track(id), point, side), 0, side

    def _angle(self, way: Toward | CurveWay) -> float:
        from everydaycad.tracks import angle_of

        return angle_of(way, self._place.points)

    def _project(self, rule: Constraint) -> Iterator[Relation]:
        """Every point of a shape where that of the edge is. `projecting.py` sees to
        the handles of a curve."""
        shape = next(it for it in self._sketch.shapes if it.id == rule.items[0])
        pairs = pair_up(shape, rule.items[1], self._place.points)
        if pairs is None:
            raise SketchError(NOT_ALIKE)
        for point, there in pairs:
            yield from _together(point, there)
        if shape.id in self._centers:
            yield SameRadius(shape.id, f"{rule.items[1]}{WHOLE}")

    def _parallel(self, a: Segment, b: Segment) -> Relation:
        a, b = _axis_first(a, b)
        if a in ACROSS:
            return self._keep_level(ACROSS[a], b)
        return Turned(a, b, 0, either_way=True)

    def _keep_level(self, axis: Literal[0, 1], line: Segment) -> Gap:
        """Both ends as far along x (0) or y (1)."""
        self._level[frozenset(line)] = 1 if axis == 0 else 0
        return Gap(axis, *line, 0)

    def _regular(self, rule: PolygonConstraint) -> Iterator[Relation]:
        """Each side is as long as the one before, and turned from it by the same angle.

        The angle has a direction, so it can't turn over or cross itself into a star.
        The last side is left out, because the others decide it.
        """
        ends = [self._lines[id] for id in rule.items]
        corners = [
            a if a in before else b
            for before, (a, b) in zip([ends[-1], *ends], ends, strict=False)
        ]
        at = [self._place.points[corner] for corner in corners]
        twice_the_area = sum(
            ax * by - ay * bx for (ax, ay), (bx, by) in pairwise([*at, at[0]])
        )
        turn = math.copysign(math.tau / len(corners), twice_the_area)
        for a, b in pairwise(pairwise(corners)):
            yield SameLength(a, b)
            yield Turned(a, b, turn)
        if rule.center:
            spokes = [(rule.center, corner) for corner in corners[:3]]
            yield from (SameLength(a, b) for a, b in pairwise(spokes))

    def _mirror(
        self, points: list[str], ends: list[Segment], rounds: list[str], line: Segment
    ) -> Iterator[Relation]:
        match points, ends, rounds:
            case [a, b], [], []:
                yield from self._mirror_points(a, b, line)
            case [], [a, b], []:
                if self._is_crossed(a, b, line):
                    b = b[1], b[0]
                yield from self._mirror_points(a[0], b[0], line)
                yield from self._mirror_points(a[1], b[1], line)
            case [], [], [a, b]:
                centers = self._centers[a], self._centers[b]
                yield from self._mirror_points(*centers, line)
                yield SameRadius(a, b)
                arcs = {s.id: s for s in self._sketch.shapes if isinstance(s, Arc)}
                if a in arcs and b in arcs:  # A mirrored arc runs the other way.
                    yield from self._mirror_points(arcs[a].start, arcs[b].end, line)
                    yield from self._mirror_points(arcs[a].end, arcs[b].start, line)

    def _mirror_points(self, a: str, b: str, line: Segment) -> Iterator[Relation]:
        first = self._first(a)
        if first != self._first(b):
            yield Mirrored(a, b, line)
        elif first not in map(self._first, line):
            yield _beside(a, line, 0)  # It is its own mirror image.

    def _is_crossed(self, a: Segment, b: Segment, line: Segment) -> bool:
        """Whether the start of one line belongs to the end of the other."""
        starts, ends = [self._first(id) for id in a], [self._first(id) for id in b]
        if starts[0] == ends[0] or starts[1] == ends[1]:
            return False
        if starts[0] == ends[1] or starts[1] == ends[0]:
            return True
        # Whichever end is drawn nearer to where the mirror puts it.
        mirrored = self._reflect(a[0], line)
        at = self._place.points
        return math.dist(mirrored, at[b[1]]) < math.dist(mirrored, at[b[0]])

    def _reflect(self, point: str, line: Segment) -> Spot:
        (x, y), (ax, ay), (bx, by) = (
            self._place.points[id] for id in (point, line[0], line[1])
        )
        dx, dy = bx - ax, by - ay
        across = (dx * (y - ay) - dy * (x - ax)) / ((dx * dx + dy * dy) or 1)
        return x + 2 * across * dy, y - 2 * across * dx

    def _meeting(self, a: str, b: str) -> str | None:
        """A point that lies on both shapes, by constraint or because they share it."""
        shared = self._on.get(a, {}).keys() & self._on.get(b, {}).keys()
        return self._on[a][min(shared)] if shared else None

    def _check_touch(self, rule: PairConstraint) -> None:
        """Only a tangent to something outside says how it touches that."""
        if rule.side is None and rule.touches is None:
            return
        is_out = sum("/" in it for it in rule.items) == 1
        is_ours = any(not is_fixed(it) for it in rule.items)
        if rule.kind != "tangent" or not is_out or not is_ours:
            message = "Only a tangent to something outside the sketch can say its side."
            raise SketchError(f"{rule.id}: {message}", [rule.id], plain=message)
        if rule.touches and not self._centers.keys() >= {*rule.items}:
            message = (
                "Only two circles or arcs can touch from the outside or the inside."
            )
            raise SketchError(f"{rule.id}: {message}", [rule.id], plain=message)

    def _is_left(self, rule: Constraint, line: Segment, center: str) -> bool:
        """Whether the center of what a line touches is on the line's left."""
        (cx, cy), (ax, ay), (bx, by) = (
            self._place.points[id] for id in (center, *line)
        )
        if way := self._place.points.get(toward(rule.id)):
            up = ((bx - ax) * way[1] - (by - ay) * way[0]) / (
                math.dist((ax, ay), (bx, by)) or 1
            )
            if abs(up) <= HARDLY:
                raise _turned_away(rule)
            # It goes from the one outside.
            return (up > 0) == is_fixed(line[0])
        return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax) >= 0

    def _line_touches(
        self, rule: Constraint, id: str, line: Segment, circle: str
    ) -> Relation:
        center = self._centers[circle]
        is_left = self._is_left(rule, line, center)
        if point := self._meeting(id, circle):
            # Where they meet, the line is square to the radius. Asking for the right
            # distance instead says nothing about small moves, so solving gets stuck.
            radius = center, point
            if toward(rule.id) not in self._place.points:
                across, _ = self._cross_and_dot(radius, line)
                is_left = across >= 0
            return Turned(radius, line, math.pi / 2 if is_left else -math.pi / 2)
        return LineTouches(circle, line, 1 if is_left else -1)

    def _circles_touch(self, rule: Constraint, a: str, b: str) -> Relation:
        ca, cb = self._centers[a], self._centers[b]
        touches = rule.touches if isinstance(rule, PairConstraint) else None
        if point := self._meeting(a, b):
            _, along = self._cross_and_dot((ca, point), (cb, point))
            is_within = touches != "outside" if touches else along >= 0
            return Turned((ca, point), (cb, point), 0 if is_within else math.pi)
        if touches == "outside":
            return CirclesTouch(a, b, (1, 1))
        if touches:
            is_first_around = (touches == "around") != is_fixed(a)
            return CirclesTouch(a, b, (1, -1) if is_first_around else (-1, 1))
        ra, rb = self._place.radii[a], self._place.radii[b]
        apart = math.dist(self._place.points[ca], self._place.points[cb])
        if abs(apart - (ra + rb)) <= abs(apart - abs(ra - rb)):
            return CirclesTouch(a, b, (1, 1))
        return CirclesTouch(a, b, (1, -1) if ra >= rb else (-1, 1))

    def _cross_and_dot(self, a: Segment, b: Segment) -> Spot:
        """Which way b points, next to a: to its left if the first is more than 0, and
        forward if the second is."""
        (ax, ay), (bx, by), (cx, cy), (dx, dy) = (
            self._place.points[id] for id in (*a, *b)
        )
        ux, uy, vx, vy = bx - ax, by - ay, dx - cx, dy - cy
        return ux * vy - uy * vx, ux * vx + uy * vy

    # Dimensions

    def _dimension(self, dimension: Dimension) -> Iterator[Relation]:
        self._check_side(dimension)
        kind, items = dimension.kind, dimension.items
        if len(items) == 2:  # What is round outside has no point to name its center by.
            items = [
                self._centers[id] if is_fixed(id) and id in self._centers else id
                for id in items
            ]
        pair = self._pair(items)
        points, _, ends, rounds = self._sorted(items)
        if len(points) + len(ends) + len(rounds) < len(items):
            raise _not_yet(dimension)
        if kind in {"horizontal", "vertical"} and pair:
            size = self._formulas.length(dimension.value)
            if size < 0:
                message = (
                    f"{dimension.id} is {size:g} mm, and can't be less than 0. For the "
                    "other side, move the point's `at` there, and use a plus size."
                )
                raise SketchError(message)
            yield self._along(0 if kind == "horizontal" else 1, pair, size, dimension)
            return
        if kind == "angle" and len(ends) == 2:
            angle = self._formulas.angle(dimension.value)
            a, (start, end) = ends
            b = (end, start) if dimension.reverse else (start, end)
            yield Turned(a, b, math.radians(angle))
            return
        if kind == "distance" and pair:
            size = self._above_zero(dimension)
            # On a level line this also says which way it goes, so it can't flip over.
            axis = self._level.get(frozenset(pair))
            yield (
                Apart(*pair, size) if axis is None else self._along(axis, pair, size)
            )
            return
        if kind in {"radius", "diameter"} and len(rounds) == 1:
            size = self._above_zero(dimension)
            yield Radius(rounds[0], size if kind == "radius" else size / 2)
            return
        if kind in {"distance", "diameter"} and ends:
            # A diameter given to a line is twice the way there.
            size = self._above_zero(dimension) / (1 if kind == "distance" else 2)
            # To an axis it is the same either way, so that can always be the line.
            line, *others = _axis_first(*reversed(ends))
            if others and toward(dimension.id) in self._place.points:
                # Its side goes from the one outside.
                line, *others = sorted(ends, key=lambda it: not is_fixed(it[0]))
            if others:  # The distance between lines needs them to be parallel.
                yield self._parallel(others[0], line)
            point = points[0] if points else others[0][0]
            yield _beside(point, line, size * self._side(point, line, dimension))
            return
        raise _not_yet(dimension)

    def _side(self, point: str, line: Segment, rule: Dimension) -> Literal[-1, 1]:
        (x, y), (ax, ay), (bx, by) = (
            self._place.points[id] for id in (point, line[0], line[1])
        )
        if way := self._place.points.get(toward(rule.id)):
            up = ((bx - ax) * way[1] - (by - ay) * way[0]) / (
                math.dist((ax, ay), (bx, by)) or 1
            )
            if abs(up) <= HARDLY:
                raise _turned_away(rule)
            return 1 if up > 0 else -1
        return 1 if (bx - ax) * (y - ay) - (by - ay) * (x - ax) >= 0 else -1

    def _check_side(self, rule: Dimension) -> None:
        """Only the way from something outside says where something goes. A plain
        distance to a point has no two sides, as it can go anywhere around that."""
        if toward(rule.id) not in self._place.points:
            return
        to_line = any(it in self._lines and "/" in it for it in rule.items)
        is_ours = any(not is_fixed(it) for it in rule.items)
        if rule.kind in {"distance", "diameter"} and to_line and is_ours:
            return
        to_point = any("/" in it for it in rule.items) and not to_line
        if rule.kind in {"horizontal", "vertical"} and to_point and is_ours:
            return
        message = (
            f"{rule.id} has a side, but only a distance to a line outside the sketch "
            "can have one, or a horizontal or vertical one to a point there. Take it "
            "out, or measure to a line."
        )
        plain = (
            "Only a distance to a line outside the sketch can say its side, or a "
            "horizontal or vertical one to a point there."
        )
        raise SketchError(message, [rule.id], plain=plain)

    def _along(
        self,
        axis: Literal[0, 1],
        pair: Segment,
        size: float,
        rule: Dimension | None = None,
    ) -> Gap:
        """Hold two points apart along x or y, on the sides where they are drawn, or on
        the one that it says."""
        a, b = pair
        if rule and (way := self._place.points.get(toward(rule.id))):
            if abs(way[axis]) <= HARDLY:
                raise _turned_away(rule)
            a, b = sorted(pair, key=lambda id: not is_fixed(id))  # from the one outside
            return Gap(axis, a, b, size) if way[axis] > 0 else Gap(axis, b, a, size)
        if self._place.points[b][axis] < self._place.points[a][axis]:
            a, b = b, a
        return Gap(axis, a, b, size)

    def _above_zero(self, dimension: Dimension) -> float:
        size = self._formulas.length(dimension.value)
        if size <= 0:
            raise SketchError(f"{dimension.id} has to be more than 0.")
        return size


def _turned_away(rule: Constraint | Dimension) -> SketchError:
    if rule.kind == "tangent":
        message = (
            f"What {rule.id} touches runs another way now, so its side "
            f'"{getattr(rule, "side", None)}" doesn\'t say where to go. '
            "Make it tangent again."
        )
        plain = "What this touches runs another way now. Make it tangent again."
        return SketchError(message, [rule.id], plain=plain)
    message = (
        f"What {rule.id} measures to runs another way now, so its side "
        f'"{getattr(rule, "side", None)}" doesn\'t say where to go. Measure it again.'
    )
    plain = "What this measures to runs another way now. Measure it again."
    return SketchError(message, [rule.id], plain=plain)


def _axis_first(*lines: Segment) -> list[Segment]:
    """The same lines, but an axis goes before any other."""
    return sorted(lines, key=lambda line: line not in ACROSS)


def _beside(point: str, line: Segment, size: float) -> Relation:
    """To an axis, that is how far along x or y it is. Nothing is simpler to solve."""
    if line not in ACROSS:
        return Beside(point, line, size)
    axis = ACROSS[line]
    if axis == 0:  # On the left of the y axis, x is less than 0.
        size = -size
    return Gap(axis, ORIGIN, point, size)


def _together(a: str, b: str) -> Iterator[Gap]:
    yield Gap(0, a, b, 0)
    yield Gap(1, a, b, 0)


def _not_yet(rule: Constraint | Dimension) -> SketchError:
    what = f"{rule.kind} on {' and '.join(rule.items)}"
    return SketchError(f"{rule.id} can't be solved yet: {what}.")


def items_of(rule: Constraint | Dimension) -> set[str]:
    """Everything a constraint or dimension is about."""
    items: set[str] = set(rule.items)
    if isinstance(rule, SymmetryConstraint):
        items.add(rule.about)
    if isinstance(rule, PolygonConstraint) and rule.center:
        items.add(rule.center)
    return items


def is_tied(sketch: Sketch, id: str) -> bool:
    """Whether a constraint or dimension is about this."""
    return any(id in items_of(it) for it in (*sketch.constraints, *sketch.dimensions))


def without_polygon(sketch: Sketch, side: str) -> Sketch:
    """A side can be changed by itself, and then it isn't a polygon any more."""
    kept = [
        rule
        for rule in sketch.constraints
        if not isinstance(rule, PolygonConstraint) or side not in rule.items
    ]
    return sketch.model_copy(update={"constraints": kept})
