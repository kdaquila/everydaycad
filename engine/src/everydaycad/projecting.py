"""Edges of earlier parts that are projected into a sketch as shapes of their own.

A constraint holds the points of such a shape where those of the edge are. Nothing
solves the handles of a curve, so `keep_projected` sets those. The page does the same in
`web/src/sketch/projecting.ts`, which `edits.python.test.ts` checks.
"""

from collections.abc import Callable, Mapping
from typing import TYPE_CHECKING

from everydaycad.format import WHOLE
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

type Spot = tuple[float, float]

NOT_ALIKE = (
    "The edge that this was projected from has another shape now. Delete this, and "
    "project the edge again."
)
OFF = 1e-6  # mm, how far a handle can be from where it should, and stay as it is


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
    match shape, there:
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
            return False


def goes_back(
    shape: Line | Curve, start: str, end: str, points: Mapping[str, Spot]
) -> bool:
    """Whether it is drawn against the way that the edge goes. An edge can be turned
    round when something else changes, and then this keeps its own way."""
    (ax, ay), (bx, by), (cx, cy), (dx, dy) = (
        points[id] for id in (shape.start, shape.end, start, end)
    )
    return (bx - ax) * (dx - cx) + (by - ay) * (dy - cy) < 0


def keep_projected(sketch: Sketch, places: Mapping[str, complex]) -> Sketch:
    """Give every projected curve the handles of its edge, as far as `places` has the
    points of that."""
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
