"""Works out which kind of dimension fits what it is given, and how big that is now."""

import math
from dataclasses import dataclass
from typing import Literal

from everydaycad.format_types import Arc, Sketch
from everydaycad.relations import (
    AXES,
    Place,
    Segment,
    SketchError,
    centers,
    is_fixed,
    segments,
)

type Kind = Literal["horizontal", "vertical", "distance", "radius", "diameter", "angle"]

PARALLEL = 1e-6
TOGETHER = 1e-5
"""How far apart two ends can be, in mm, and still make a corner."""


@dataclass(frozen=True)
class Size:
    kind: Kind
    items: list[str]
    value: float
    reverse: bool = False


def size_of(
    sketch: Sketch, place: Place, items: list[str], kind: Kind | None, beside: bool
) -> Size:
    """What a dimension on these is, in a sketch that also has what is outside it.

    Without a kind, it is the one that says the most: the length of a line, the diameter
    of a circle, the angle between two lines unless they are parallel. `beside` asks for
    the other angle between two lines.
    """
    lines, rounds = segments(sketch), centers(sketch)
    at = place.points
    for item in items:
        if item not in at and item not in lines and item not in rounds:
            raise SketchError(f'A dimension can\'t hold "{item}".')
    if len(items) == 1:
        [item] = items
        if item in rounds:
            arc = any(it.id == item and isinstance(it, Arc) for it in sketch.shapes)
            kind = kind or ("radius" if arc else "diameter")
            radius = place.radii[item]
            return Size(kind, items, radius * 2 if kind == "diameter" else radius)
        if item in AXES:
            raise SketchError("An axis has no size. Give a second thing to measure to.")
        if item not in lines:
            raise SketchError("A point has no size. Give a second thing to measure to.")
        return _between(kind, items, place, lines[item])
    if len(items) != 2:
        raise SketchError("A dimension is about one thing, or two.")
    if AXES.keys() & {*items} and all(map(is_fixed, items)):
        raise SketchError(
            "Nothing can move either of these. One has to be something in the sketch."
        )
    points = [id for id in items if id in at]
    if len(points) == 2:
        return _between(kind, items, place, (points[0], points[1]))
    if items[0] in AXES and kind != "angle":
        items = items[::-1]  # It is what the other one is measured from.
    ends = [lines[id] for id in items if id in lines]
    if points and ends:
        far = _off(place, points[0], ends[0])
    elif len(ends) == 2:
        turn = math.sin(_turn(place, *ends))
        if kind == "angle" or (kind is None and abs(turn) > PARALLEL):
            return _angle(place, items, ends, beside)
        far = _off(place, ends[0][0], ends[1])
    else:
        raise SketchError("A dimension can't measure between these.")
    return Size(kind or "distance", items, far * 2 if kind == "diameter" else far)


def _between(kind: Kind | None, items: list[str], place: Place, pair: Segment) -> Size:
    (ax, ay), (bx, by) = (place.points[id] for id in pair)
    across, up = abs(bx - ax), abs(by - ay)
    sizes = {"horizontal": across, "vertical": up}
    kind = kind or "distance"
    return Size(kind, items, sizes.get(kind, math.hypot(across, up)))


def _off(place: Place, point: str, line: Segment) -> float:
    (x, y), (ax, ay), (bx, by) = (place.points[id] for id in (point, *line))
    dx, dy = bx - ax, by - ay
    return abs(dx * (y - ay) - dy * (x - ax)) / (math.hypot(dx, dy) or 1)


def _turn(place: Place, a: Segment, b: Segment) -> float:
    """From one line to the other, counter-clockwise, from 0 to a full turn."""
    (ax, ay), (bx, by), (cx, cy), (dx, dy) = (place.points[id] for id in (*a, *b))
    return (math.atan2(dy - cy, dx - cx) - math.atan2(by - ay, bx - ax)) % math.tau


def _angle(place: Place, items: list[str], ends: list[Segment], beside: bool) -> Size:
    """The angle inside the corner that two lines make, or else the smaller one."""
    a, b = ends
    turn = _turn(place, a, b)
    joined = [
        i == j
        for i, one in enumerate(a)
        for j, other in enumerate(b)
        if math.dist(place.points[one], place.points[other]) < TOGETHER
        # An axis goes on past the origin, so it makes no corner there.
        and AXES.keys().isdisjoint(items)
    ]
    small = min(turn, math.tau - turn)
    if joined:
        # It is between the ways that both lines go from there.
        wanted = small if joined[0] else math.pi - small
    else:
        wanted = min(small, math.pi - small)
    if beside:
        wanted = math.pi - wanted
    # Either line can go first, and the second can be taken the other way round.
    back = [items[1], items[0]]
    options = [
        (turn, items, False),
        (-turn % math.tau, back, False),
        ((turn + math.pi) % math.tau, items, True),
        ((math.pi - turn) % math.tau, back, True),
    ]
    size, order, reverse = min(options, key=lambda it: abs(it[0] - wanted))
    return Size("angle", order, math.degrees(size), reverse)
