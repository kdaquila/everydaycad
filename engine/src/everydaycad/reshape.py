"""Takes points and lines out of a sketch, and splits and joins them.

The same as `web/src/sketch/tools/editing/reshape.ts`, which `edits.python.test.ts`
checks. `bending.py` has the rest of it.
"""

import math
from collections.abc import Callable, Iterable, Mapping, Sequence
from contextlib import suppress
from dataclasses import dataclass
from itertools import product
from typing import TYPE_CHECKING

from everydaycad import bending
from everydaycad.copying import points_of
from everydaycad.flat import Bent, Bow, Side, handle_of, point_of
from everydaycad.format import LEAST_RHO
from everydaycad.format_types import (
    Arc,
    Circle,
    Conic,
    Curve,
    Line,
    Point,
    PolygonConstraint,
    Shape,
    Sketch,
)
from everydaycad.relations import SketchError, Spot, items_of, without_polygon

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


def _without_rules(sketch: Sketch, gone: set[str]) -> None:
    """A polygon can do without its center, but every side has to be there."""
    for rule in sketch.constraints:
        if isinstance(rule, PolygonConstraint) and rule.center in gone:
            rule.center = None
    sketch.constraints = [
        it for it in sketch.constraints if it.id not in gone and not items_of(it) & gone
    ]
    sketch.dimensions = [
        it for it in sketch.dimensions if it.id not in gone and not items_of(it) & gone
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
    rho: float = 0,
) -> tuple[Sketch, str, str]:
    """Add a point to a line, arc or curve, as near as it gets to `at`. The first half
    keeps the id. Gives back the ids of the point and the second half too. `rho` is what
    that of a conic comes to."""
    old = sketch
    sketch = without_polygon(sketch.model_copy(deep=True), id)
    index, shape = next(
        (index, it) for index, it in enumerate(sketch.shapes) if it.id == id
    )
    if isinstance(shape, Circle):
        raise SketchError(f"{id} is a circle, which has no ends. Use trim to cut it.")
    is_bent = isinstance(shape, Curve | Conic)
    if any(
        id in items_of(rule) and (rule.kind not in FITS_HALF or is_bent)
        for rule in sketch.constraints
    ) or (is_bent and any(id in it.items for it in sketch.dimensions)):
        raise SketchError(f"A constraint needs {id} in one piece. Take that out first.")
    start, end = places[shape.start], places[shape.end]
    type: bending.PointType = "corner"
    halves, whole, t = None, None, 0.0
    if isinstance(shape, Curve):
        halves = _halves(old, places, shape, at)
        spot = halves.spot if halves else None
        type = "smooth" if halves and halves.handles else "automatic"
    elif isinstance(shape, Conic):
        there = _complex(places)
        a, corner, b = (there[it] for it in (shape.start, shape.corner, shape.end))
        whole = Bow(a, corner, b, rho / (1 - rho))
        t = whole.nearest(complex(*at))
        here = whole.at(t)
        is_end = min(abs(here - whole.at(end)) for end in (0, 1)) < 1e-6
        spot = None if is_end else (here.real, here.imag)
    elif isinstance(shape, Line):
        spot = _on_line(start, end, at)
        _about_ends(sketch, shape)
    else:
        spot = _on_arc(start, end, places[shape.center], at)
    if spot is None:
        raise SketchError(f"That is at an end of {id}, which has a point already.")
    point = new_id(sketch, "p")
    sketch.points.append(Point(id=point, at=_tidy(*spot), type=type))
    letters = {"line": "l", "arc": "a", "curve": "s", "conic": "k"}
    second = new_id(sketch, letters[shape.kind])
    fields = {"id": second, "start": point, "name": None}
    sketch.shapes.insert(index + 1, shape.model_copy(update=fields))
    shape.end = point
    if whole:
        _halve(sketch, whole, t, (shape, sketch.shapes[index + 1]), new_id)
    if halves and halves.handles:
        sketch = _bend_halves(sketch, old, places, (id, second), halves.handles)
    return sketch, point, second


def _tidy(x: float, y: float) -> Spot:
    return round(x, 6) + 0.0, round(y, 6) + 0.0


def _halve(
    sketch: Sketch,
    whole: Bow,
    t: float,
    halves: tuple[Shape, Shape],
    new_id: Callable[[Sketch, str], str],
) -> None:
    """Give both halves of a conic a corner and rho that keep them on it. What held
    the corner that it had goes with that."""
    for half, ends in zip(halves, ((0, t), (t, 1)), strict=True):
        assert isinstance(half, Conic)
        old, part = half.corner, whole.part(*ends)
        half.corner, half.rho = new_id(sketch, "p"), rho_of(part)
        spot = _tidy(part.corner.real, part.corner.imag)
        sketch.points.append(Point(id=half.corner, at=spot))
        if not any(old in points_of(shape) for shape in sketch.shapes):
            sketch.points = [it for it in sketch.points if it.id != old]
            _without_rules(sketch, {old})


def rho_of(bow: Bow) -> float:
    rho = round(bow.weight / (1 + bow.weight), 9)
    return min(max(rho, LEAST_RHO), 1 - LEAST_RHO)


@dataclass(frozen=True)
class _Halves:
    """A curve in two, which lie exactly on the whole."""

    spot: Spot
    handles: tuple[complex, complex, complex, complex] | None
    """Of the first half and then the second. None if they are all worked out."""


def _halves(sketch: Sketch, places: Places, curve: Curve, at: Spot) -> _Halves | None:
    there = _complex(places)
    start, end = there[curve.start], there[curve.end]
    out = handle_of(sketch, there, (curve, "start"))
    back = handle_of(sketch, there, (curve, "end"))
    t = Bent((start, start + out, end + back, end)).nearest(complex(*at))
    # Not the way between the ends, as a curve can come back to where it started.
    long = abs(out) + abs(end + back - start - out) + abs(back)
    if min(t, 1 - t) * long < 1e-6:
        return None
    a = start + out * t
    middle = start + out + (end + back - start - out) * t
    c = end + back * (1 - t)
    d, e = a + (middle - a) * t, middle + (c - middle) * t
    spot = d + (e - d) * t
    is_automatic = all(
        bending.type_of(sketch, id) == "automatic" for id in (curve.start, curve.end)
    )
    own = curve.start_handle or curve.end_handle
    handles = out * t, d - spot, e - spot, back * (1 - t)
    return _Halves(
        (spot.real, spot.imag), None if is_automatic and not own else handles
    )


def _bend_halves(
    sketch: Sketch,
    old: Sketch,
    places: Places,
    ids: tuple[str, str],
    handles: tuple[complex, complex, complex, complex],
) -> Sketch:
    first, second = (bending.curve_in(sketch, id) for id in ids)
    first = bending.with_handle(first, "start", handles[0])
    first = bending.with_handle(first, "end", handles[1])
    second = bending.with_handle(second, "start", handles[2])
    second = bending.with_handle(second, "end", handles[3])
    sketch = bending.with_shape(bending.with_shape(sketch, first), second)
    outer = first.start, second.end
    there = _complex(places)
    # An automatic point would work its handle out again, and bend what was there.
    for point in outer:
        if bending.type_of(sketch, point) == "automatic":
            sketch = bending.own_handles(sketch, old, there, point, first.id)
    now = there | {first.end: complex(*sketch.points[-1].at)}
    return bending.even_out(sketch, now, outer)


def _complex(places: Places) -> dict[str, complex]:
    return {id: complex(*at) for id, at in places.items()}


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


def _about_ends(sketch: Sketch, line: Line) -> None:
    """What said something about the whole line says it about its ends."""
    for rule in (*sketch.constraints, *sketch.dimensions):
        if rule.kind in {"horizontal", "vertical", "distance"} and list(rule.items) == [
            line.id
        ]:
            rule.items = [line.start, line.end]


def close_gap(sketch: Sketch, places: Places, id: str) -> tuple[Sketch, str, str, bool]:
    """Take out a point between two lines or curves, and make one of them, which keeps
    the shape as well as one curve can. The first of the two keeps its id and its
    direction. Gives back the ids of that one and the other, and whether both went the
    same way."""
    there = _complex(places)
    ends = bending.ends_at(sketch, id)
    if len(ends) != 2 or any(
        isinstance(it, Arc | Circle | Conic) and id in points_of(it)
        for it in sketch.shapes
    ):
        message = f"{id} isn't between two lines or curves, and nothing else."
        raise SketchError(f"{message} To delete it, use remove_items.")
    a, b = ends
    first, other = a[0], b[0]
    assert isinstance(first, Line | Curve)
    from_, to = (point_of((shape, bending.far_side(side))) for shape, side in ends)
    if from_ == to or id in {from_, to}:
        raise SketchError("There would be nothing left. Take out the lines instead.")
    if first.construction != other.construction:
        message = f"One of {first.id} and {other.id} is a construction line, so they"
        raise SketchError(f"{message} can't be one line.")
    is_line = isinstance(first, Line) and isinstance(other, Line)
    if is_line and any(
        isinstance(it, Line) and {it.start, it.end} == {from_, to}
        for it in sketch.shapes
    ):
        raise SketchError("There is already a line across the gap.")

    def handle(shape: Shape, side: Side) -> complex:
        is_curve = isinstance(shape, Curve)
        return handle_of(sketch, there, (shape, side)) if is_curve else 0

    def outer(shape: Shape, side: Side) -> complex | None:
        """The other end's handle, unless that point works it out by itself."""
        if not isinstance(shape, Curve):
            return None
        far = shape, bending.far_side(side)
        is_automatic = bending.type_of(sketch, point_of(far)) == "automatic"
        if is_automatic and bending.own_handle(far) is None:
            return None
        return handle(*far)

    # Splitting a curve does it in this ratio, so this undoes that exactly.
    near, far = abs(handle(*a)), abs(handle(*b))
    if near <= bending.NOTHING or far <= bending.NOTHING:
        near, far = bending.span_of(there, a), bending.span_of(there, b)
    share = near / (near + far) if near + far > bending.NOTHING else 0.5
    is_forward = a[1] == "end"
    fields = {
        "id": first.id,
        "name": first.name,
        "start": from_ if is_forward else to,
        "end": to if is_forward else from_,
        "construction": first.construction,
        "drawing": first.drawing if first.drawing == other.drawing else None,
    }
    joined: Line | Curve = Line.model_validate({**fields, "kind": "line"})
    if not is_line:
        joined = Curve.model_validate({**fields, "kind": "curve"})
        for end, part in ((a, share), (b, 1 - share)):
            side: Side = "start" if (end is a) == is_forward else "end"
            pull = outer(*end)
            if pull is not None and part:
                pull /= part
            joined = bending.with_handle(joined, side, pull)
    new = sketch.model_copy(deep=True)
    new.points = [point for point in new.points if point.id != id]
    new.shapes = [
        joined if shape.id == first.id else shape
        for shape in new.shapes
        if shape.id != other.id
    ]
    # What was said about the first one was about a shorter line.
    _without_rules(new, {id, first.id, other.id})
    new = bending.even_out(new, there, (from_, to))
    new = bending.settle(bending.straighten_at(new, joined.start), there)
    return new, first.id, other.id, a[1] != b[1]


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
