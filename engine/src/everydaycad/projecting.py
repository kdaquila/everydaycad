"""Edges of earlier parts, and lines of earlier sketches, that are projected into a
sketch as shapes of their own. Both are called edges here.

A constraint holds the points of such a shape where those of the edge are. Nothing
solves the handles of a curve or the rho of a conic, so `keep_projected` sets those. The
page does the same in `web/src/sketch/projecting.ts`, which `edits.python.test.ts`
checks.
"""

import cmath
import math
from collections.abc import Callable, Mapping
from typing import TYPE_CHECKING

from everydaycad.format import LEAST_RHO, WHOLE
from everydaycad.format_types import (
    Arc,
    Circle,
    Conic,
    Curve,
    Line,
    PairConstraint,
    Point,
    Shape,
    Sketch,
)

if TYPE_CHECKING:
    from everydaycad.outside import Fixed

PARABOLA = 0.5  # the rho of one
type Spot = tuple[float, float]

NOT_ALIKE = (
    "What this was projected from has another shape now. Delete this, and project it "
    "again."
)
OFF = 1e-6  # mm, how far a handle can be from where it should, and stay as it is
SAME_RHO = 1e-8


def points_of_edge(edge: str, points: Mapping[str, Spot]) -> list[str]:
    """The ids that `with_outside` gives them."""
    ids = (f"{edge}{WHOLE}|{n}" for n in range(4))
    return [id for id in ids if id in points]


def pair_up(
    shape: Shape, edge: str, points: Mapping[str, Spot]
) -> list[tuple[str, str]] | None:
    """Each point of a projected shape, with the point of the edge where it goes. None
    if the edge isn't that kind of thing."""
    there = points_of_edge(edge, points)
    if isinstance(shape, Conic) != (rho_there(edge, points) is not None):
        return None
    match shape, there:
        case Conic(), [start, corner, end]:
            if goes_back(shape, start, end, points):
                start, end = end, start
            return [
                (shape.start, start),
                (shape.corner, corner),
                (shape.end, end),
            ]
        case Circle(), [center]:
            return [(shape.center, center)]
        case Arc(), [center, start, end]:
            return [(shape.center, center), (shape.start, start), (shape.end, end)]
        case (Line(), [start, end]) | (Curve(), [start, _, _, end]):
            if goes_back(shape, start, end, points):
                start, end = end, start
            return [(shape.start, start), (shape.end, end)]
        case _:
            return None


def rho_there(edge: str, points: Mapping[str, Spot]) -> float | None:
    """The rho of an edge that is a conic, from where its top is."""
    from everydaycad.outside import TOP

    top = points.get(f"{edge}{WHOLE}{TOP}")
    there = points_of_edge(edge, points)
    if top is None or len(there) != 3:
        return None
    a, c, b = (complex(*points[id]) for id in there)
    middle = (a + b) / 2
    far = abs(c - middle)
    rho = abs(complex(*top) - middle) / far if far else PARABOLA
    return tidy_rho(rho)


def tidy_rho(rho: float) -> float:
    return min(max(round(rho, 9), LEAST_RHO), 1 - LEAST_RHO)


def seen_as(shape: Shape, seen: "Fixed") -> "Fixed":
    """The same edge, in the way that this shape goes by it. A parabola is both a conic
    and a cubic curve. So a conic stays one when its rho gets to be 0.5, and what was
    projected as a curve still is one there. Part of a circle is one too, for a sketch
    that leaned and lies flat now."""
    from everydaycad.outside import Fixed

    at = [complex(*point) for point in seen.points]
    if seen.radius is not None:
        if not isinstance(shape, Conic) or len(at) != 3:
            return seen
        center, start, end = at
        half = cmath.phase((end - center) / (start - center)) % math.tau / 2
        weight = math.cos(half)
        rho = weight / (1 + weight)
        if rho < LEAST_RHO:
            return seen
        corner = center + (start - center) * cmath.rect(1 / weight, half)
        points = [seen.points[1], (corner.real, corner.imag), seen.points[2]]
        return Fixed(points, rho=rho)
    if isinstance(shape, Curve) and seen.rho is not None:
        if abs(seen.rho - PARABOLA) > 1e-9:
            return seen
        a, c, b = at
        poles = a, a + (c - a) * 2 / 3, b + (c - b) * 2 / 3, b
        return Fixed([(it.real, it.imag) for it in poles])
    if isinstance(shape, Conic) and seen.rho is None and len(at) == 4:
        a, b, c, d = at
        corner, other = (3 * b - a) / 2, (3 * c - d) / 2
        if abs(corner - other) <= 1e-6 * max(abs(d - a), abs(corner - a)):
            corner = (corner + other) / 2
            points = [seen.points[0], (corner.real, corner.imag), seen.points[3]]
            return Fixed(points, rho=PARABOLA)
    return seen


def fits(shape: Shape, seen: "Fixed") -> bool:
    """Whether it can still be that edge."""
    count = len(seen.points)
    match shape:
        case Circle():
            return seen.radius is not None and count == 1
        case Arc():
            return seen.radius is not None and count == 3
        case Line():
            return seen.radius is None and count == 2
        case Curve():
            return seen.radius is None and count == 4
        case Conic():
            return seen.rho is not None and count == 3


def goes_back(
    shape: Line | Curve | Conic, start: str, end: str, points: Mapping[str, Spot]
) -> bool:
    """Whether it is drawn against the way that the edge goes. An edge can be turned
    round when something else changes, and then this keeps its own way."""
    (ax, ay), (bx, by), (cx, cy), (dx, dy) = (
        points[id] for id in (shape.start, shape.end, start, end)
    )
    return (bx - ax) * (dx - cx) + (by - ay) * (dy - cy) < 0


def keep_projected(sketch: Sketch, places: Mapping[str, complex]) -> Sketch:
    """Give every projected curve the handles of its edge, and every conic its rho, as
    far as `places` has the points of that."""
    edges = {
        rule.items[0]: rule.items[1]
        for rule in sketch.constraints
        if rule.kind == "projected"
    }
    if not edges:
        return sketch
    points = {id: (at.real, at.imag) for id, at in places.items()}
    shapes: list[Shape] = []
    for shape in sketch.shapes:
        if isinstance(shape, Conic) and shape.id in edges:
            rho = rho_there(edges[shape.id], points)
            now = shape.rho
            if rho is not None and (isinstance(now, str) or abs(now - rho) > SAME_RHO):
                shape = shape.model_copy(update={"rho": rho})
        if isinstance(shape, Curve) and shape.id in edges:
            there = points_of_edge(edges[shape.id], points)
            if len(there) == 4:
                if goes_back(shape, there[0], there[3], points):
                    there.reverse()
                a, b, c, d = (places[id] for id in there)
                shape = _with_handles(shape, b - a, c - d)
        shapes.append(shape)
    return sketch.model_copy(update={"shapes": shapes})


def _with_handles(curve: Curve, start: complex, end: complex) -> Curve:
    def is_off(now: Spot | None, wanted: complex) -> bool:
        return abs(complex(*(now or (0, 0))) - wanted) > OFF

    if not is_off(curve.start_handle, start) and not is_off(curve.end_handle, end):
        return curve
    return curve.model_copy(
        update={"start_handle": _handle(start), "end_handle": _handle(end)}
    )


def _handle(way: complex) -> Spot | None:
    at = round(way.real, 6) + 0.0, round(way.imag, 6) + 0.0
    return at if any(at) else None


def edge_of(sketch: Sketch, id: str) -> str | None:
    """The edge that a shape is projected from."""
    rules = [it for it in sketch.constraints if it.kind == "projected"]
    return next((it.items[1] for it in rules if it.items[0] == id), None)


def original_of(sketch: Sketch, id: str) -> str | None:
    """What gives this its shape and is projected: itself, or what it is a mirror image
    of."""
    pairs = [it.items for it in sketch.constraints if it.kind == "symmetric"]
    found = [id]
    for each in found:
        if edge_of(sketch, each):
            return each
        found += [
            other
            for pair in pairs
            if each in pair
            for other in pair
            if other not in found
        ]
    return None


def add_projected(
    sketch: Sketch, edge: str, seen: "Fixed", new_id: Callable[[str], str]
) -> Shape:
    """Add an edge as a shape, and hold it there. `seen` is all of the edge."""

    def point(at: Spot) -> str:
        x, y = round(at[0], 6) + 0.0, round(at[1], 6) + 0.0
        is_bent = seen.radius is None and len(seen.points) == 4
        new = Point(id=new_id("p"), at=(x, y), type="free" if is_bent else "corner")
        sketch.points.append(new)
        return new.id

    shape: Shape
    match seen.radius, list(seen.points):
        case None, [a, b]:
            start, end = point(a), point(b)
            shape = Line(id=new_id("l"), kind="line", start=start, end=end)
        case None, [a, b, c, d]:
            start, end = point(a), point(d)
            curve = Curve(id=new_id("s"), kind="curve", start=start, end=end)
            out, back = complex(*b) - complex(*a), complex(*c) - complex(*d)
            shape = _with_handles(curve, out, back)
        case None, [a, c, b]:
            assert seen.rho is not None
            start, end, corner = point(a), point(b), point(c)
            shape = Conic(
                id=new_id("k"),
                kind="conic",
                start=start,
                end=end,
                corner=corner,
                rho=tidy_rho(seen.rho),
            )
        case float() | int() as radius, [a]:
            center, id = point(a), new_id("o")
            shape = Circle(id=id, kind="circle", center=center, radius=radius)
        case _, [a, b, c]:
            center, start, end = point(a), point(b), point(c)
            shape = Arc(id=new_id("a"), kind="arc", center=center, start=start, end=end)
        case _:
            raise ValueError("This isn't all of an edge.")
    sketch.shapes.append(shape)
    sketch.constraints.append(
        PairConstraint(id=new_id("c"), kind="projected", items=(shape.id, edge))
    )
    return shape
