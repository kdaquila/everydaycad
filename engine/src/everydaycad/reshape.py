"""Takes points and lines out of a sketch, and adds points to lines.

The same as `web/src/sketch/tools/editing/reshape.ts`, which `edits.python.test.ts`
checks. Curves can be deleted, but only the app can split or join them.
"""

import math
from collections.abc import Callable, Iterable, Mapping, Sequence
from contextlib import suppress
from itertools import product
from typing import TYPE_CHECKING

from everydaycad.format_types import (
    Arc,
    Circle,
    Constraint,
    Curve,
    Dimension,
    Line,
    Point,
    PolygonConstraint,
    Shape,
    Sketch,
    SymmetryConstraint,
)
from everydaycad.relations import SketchError, Spot

if TYPE_CHECKING:
    from everydaycad.areas import SketchAreas

type Places = Mapping[str, Spot]

FITS_HALF = {
    "horizontal",
    "vertical",
    "coincident",
    "tangent",
    "parallel",
    "perpendicular",
}
"""Constraints that are as true for half of a line or arc."""


def points_of(shape: Shape) -> list[str]:
    if isinstance(shape, Circle):
        return [shape.center]
    center = [shape.center] if isinstance(shape, Arc) else []
    return [shape.start, shape.end, *center]


def _items_of(rule: Constraint | Dimension) -> set[str]:
    items: set[str] = set(rule.items)
    if isinstance(rule, SymmetryConstraint):
        items.add(rule.about)
    if isinstance(rule, PolygonConstraint) and rule.center:
        items.add(rule.center)
    return items


def _without_rules(sketch: Sketch, gone: set[str]) -> None:
    """A polygon can do without its center, but every side has to be there."""
    for rule in sketch.constraints:
        if isinstance(rule, PolygonConstraint) and rule.center in gone:
            rule.center = None
    sketch.constraints = [
        it
        for it in sketch.constraints
        if it.id not in gone and not _items_of(it) & gone
    ]
    sketch.dimensions = [
        it for it in sketch.dimensions if it.id not in gone and not _items_of(it) & gone
    ]


def remove(sketch: Sketch, ids: Sequence[str]) -> Sketch:
    """Without these points, shapes, constraints and dimensions, and without what can't
    be there without them."""
    sketch = sketch.model_copy(deep=True)
    gone = set(ids)
    removed = [
        it for it in sketch.shapes if it.id in gone or gone.intersection(points_of(it))
    ]
    left = [shape for shape in sketch.shapes if shape not in removed]
    gone |= {shape.id for shape in removed}
    # The center of a polygon goes once all of its sides do.
    used = {point for shape in left for point in points_of(shape)}
    idle = {point for shape in removed for point in points_of(shape)}
    for rule in sketch.constraints:
        if isinstance(rule, PolygonConstraint) and rule.center:
            (idle if gone.issuperset(rule.items) else used).add(rule.center)
    gone |= idle - used
    sketch.points = [point for point in sketch.points if point.id not in gone]
    sketch.shapes = left
    _without_rules(sketch, gone)
    return sketch


def split(
    sketch: Sketch,
    places: Places,
    id: str,
    at: Spot,
    new_id: Callable[[Sketch, str], str],
) -> tuple[Sketch, str, str]:
    """Add a point to a line or arc, as near as it gets to `at`. The first half keeps
    the id. Gives back the ids of the point and the second half too."""
    sketch = sketch.model_copy(deep=True)
    index, shape = next(
        (index, it) for index, it in enumerate(sketch.shapes) if it.id == id
    )
    if not isinstance(shape, Line | Arc):
        kind = "circle" if isinstance(shape, Circle) else "curve"
        raise SketchError(f"{id} is a {kind}. This only works on lines and arcs.")
    _without_polygon(sketch, id)
    if any(
        rule.kind not in FITS_HALF and id in _items_of(rule)
        for rule in sketch.constraints
    ):
        raise SketchError(f"A constraint needs {id} in one piece. Take that out first.")
    start, end = places[shape.start], places[shape.end]
    if isinstance(shape, Line):
        spot = _on_line(start, end, at)
        _about_ends(sketch, shape)
    else:
        spot = _on_arc(start, end, places[shape.center], at)
    if spot is None:
        raise SketchError(f"That is at an end of {id}, which has a point already.")
    point = new_id(sketch, "p")
    x, y = spot
    sketch.points.append(Point(id=point, at=(round(x, 6) + 0, round(y, 6) + 0)))
    second = new_id(sketch, "l" if isinstance(shape, Line) else "a")
    fields = {"id": second, "start": point, "name": None}
    sketch.shapes.insert(index + 1, shape.model_copy(update=fields))
    shape.end = point
    return sketch, point, second


def _on_line(start: Spot, end: Spot, at: Spot) -> Spot | None:
    way = end[0] - start[0], end[1] - start[1]
    length = math.hypot(*way)
    if not length:
        return None
    along = (at[0] - start[0]) * way[0] + (at[1] - start[1]) * way[1]
    t = along / length**2
    if t * length < 1e-6 or (1 - t) * length < 1e-6:
        return None
    return start[0] + way[0] * t, start[1] + way[1] * t


def _on_arc(start: Spot, end: Spot, center: Spot, at: Spot) -> Spot | None:
    """An arc goes counter-clockwise."""

    def angle(spot: Spot) -> float:
        return math.atan2(spot[1] - center[1], spot[0] - center[0])

    first = angle(start)
    whole = (angle(end) - first) % math.tau or math.tau
    there = (angle(at) - first) % math.tau
    if not 1e-6 < there < whole - 1e-6:
        return None
    radius = math.dist(start, center)
    turned = first + there
    return (
        center[0] + radius * math.cos(turned),
        center[1] + radius * math.sin(turned),
    )


def _without_polygon(sketch: Sketch, side: str) -> None:
    """A side can be changed by itself, and then it isn't a polygon any more."""
    sketch.constraints = [
        rule
        for rule in sketch.constraints
        if not isinstance(rule, PolygonConstraint) or side not in rule.items
    ]


def _about_ends(sketch: Sketch, line: Line) -> None:
    """What said something about the whole line says it about its ends."""
    for rule in (*sketch.constraints, *sketch.dimensions):
        if rule.kind in {"horizontal", "vertical", "distance"} and list(rule.items) == [
            line.id
        ]:
            rule.items = [line.start, line.end]


def close_gap(sketch: Sketch, id: str) -> tuple[Sketch, str, str]:
    """Take out a point between two lines, and make one line of them. The first of the
    two keeps its id and its direction. Gives back the ids of that one and the other."""
    sketch = sketch.model_copy(deep=True)
    shapes = sketch.shapes
    ends = [shape for shape in shapes if id in points_of(shape)]
    if len(ends) != 2 or not all(isinstance(it, Line) for it in ends):
        raise SketchError(f"{id} isn't between two straight lines, and nothing else.")
    a, b = (shape for shape in ends if isinstance(shape, Line))
    outer = [line.end if line.start == id else line.start for line in (a, b)]
    if outer[0] == outer[1]:
        raise SketchError("There would be nothing left. Take out the lines instead.")
    if a.construction != b.construction:
        message = f"One of {a.id} and {b.id} is a construction line, so they can't be"
        raise SketchError(f"{message} one line.")
    if any(isinstance(it, Line) and {it.start, it.end} == {*outer} for it in shapes):
        raise SketchError("There is already a line across the gap.")
    smooth = {it.id for it in sketch.points if it.type in {"smooth", "symmetric"}}
    if any(
        isinstance(it, Curve) and smooth & {*outer} & {it.start, it.end}
        for it in shapes
    ):
        message = "A curve goes on smoothly from one of these lines, and would bend."
        raise SketchError(f"{message} Only the app can do that.")
    if a.end == id:
        a.end = outer[1]
    else:
        a.start = outer[1]
    sketch.points = [point for point in sketch.points if point.id != id]
    sketch.shapes = [shape for shape in shapes if shape is not b]
    # What was said about the first one was about a shorter line.
    _without_rules(sketch, {id, a.id, b.id})
    return sketch, a.id, b.id


# The names of areas, by the shapes around them


def around_split(
    around: Sequence[str],
    id: str,
    second: str,
    areas: "tuple[SketchAreas, SketchAreas] | None",
) -> list[str]:
    """The same area, once a line is two. Where lines cross, an area can lie along only
    a part of a line, and so have only one of the halves around it. `areas` are all
    there were before and all there are now, or None if a problem keeps them from being
    found."""
    from everydaycad.areas import AreaLost

    def swapped(ways: Iterable[tuple[str, ...]]) -> list[str]:
        left = iter(ways)
        return [
            new
            for name in around
            for new in (next(left) if name.removeprefix("-") == id else (name,))
        ]

    def ways(name: str) -> list[tuple[str, ...]]:
        both = (id, second) if name == id else (f"-{second}", f"-{id}")
        return [both, both[:1], both[1:]]

    there = [ways(name) for name in around if name.removeprefix("-") == id]
    whole = swapped(each[0] for each in there)
    if areas is None:
        return whole
    before, after = areas
    try:
        spot = before.inside(before.find(around))
        if spot is None or len(there) > 4:
            return whole
        area = after.at(spot)
    except AreaLost:
        return whole
    for choice in product(*there):
        name = swapped(choice)
        with suppress(AreaLost):
            if after.find(name) == area:
                return name
    return whole


def around_joined(
    around: Sequence[str], kept: str, gone: str, *, same_way: bool
) -> list[str]:
    """The same area, once two lines are one. `same_way` says whether both went along it
    in the same direction."""
    signs = ("", "-") if same_way else ("-", "")
    swaps = {gone: f"{signs[0]}{kept}", f"-{gone}": f"{signs[1]}{kept}"}
    names = [swaps.get(name, name) for name in around]
    return [
        name
        for index, name in enumerate(names)
        # They were beside each other, so now it is there twice.
        if name != names[index - 1]
        or len(names) == 1
        or around[index] == around[index - 1]
    ]
