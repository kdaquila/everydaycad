"""Which side of something outside a sketch a dimension is on.

What is outside can grow or move past the place where the sketch was drawn. So a
distance to it says which way it goes from there, by the axes of the document, in the
words that `told.py` has. `outside.py` puts that into the sketch, and `relations.py`
goes by it. `whichSide.ts` says it the same way in the page.
"""

import math
from collections.abc import Collection
from dataclasses import replace

from everydaycad.format_types import Dimension, Sketch
from everydaycad.outside import Outside, with_outside
from everydaycad.relations import (
    Place,
    Segment,
    SketchError,
    Spot,
    centers,
    is_fixed,
    segments,
    toward,
)
from everydaycad.told import along

NEAR = 1e-5
"""Closer than this, in mm, it is on neither side."""


def sides_in(sketch: Sketch, outside: Outside, place: Place) -> dict[str, str]:
    """What each dimension that goes outside should say, when everything is at these
    places. Those that need no side, or are on neither, aren't there."""
    full = with_outside(sketch, outside)
    # Only the sketch has to be somewhere else.
    points = {point.id: point.at for point in full.points}
    all = replace(place, points={**place.points, **points, **_own(place)})
    axes = next((it.axes for it in outside.values() if it.axes), None)
    if axes is None:
        return {}
    found: dict[str, str] = {}
    for rule in full.dimensions:
        if way := _way(full, all, rule):
            size = math.hypot(*way)
            x, y, z = (
                (way[0] * a + way[1] * b) / size for a, b in zip(*axes, strict=True)
            )
            found[rule.id] = along((x, y, z))
    return found


def on_wrong_side(sketch: Sketch, place: Place) -> SketchError | None:
    """What is wrong with these places, if a dimension isn't on the side it says."""
    for rule, _ in _astray(sketch, place):
        message = (
            f'{rule.id} can\'t stay on the side it says, which is "{rule.side}" of '
            "what it measures to."
        )
        plain = "This can't stay on its side of what it measures to."
        return SketchError(message, [rule.id], plain=plain)
    return None


def brought_over(sketch: Sketch, place: Place) -> Place | None:
    """All of the sketch moved, so that the first dimension that isn't on the side it
    says is as far on the other side. None if they all are where they should be."""
    for _, (x, y) in _astray(sketch, place):
        points = {
            id: at if is_fixed(id) else (at[0] + x, at[1] + y)
            for id, at in place.points.items()
        }
        return replace(place, points=points)
    return None


def _astray(sketch: Sketch, place: Place) -> Collection[tuple[Dimension, Spot]]:
    """The dimensions on the wrong side, with how far to move what they are about."""
    found: list[tuple[Dimension, Spot]] = []
    for rule in sketch.dimensions:
        said = place.points.get(toward(rule.id))
        way = said and _way(sketch, place, rule)
        if not said or not way:
            continue
        size = math.hypot(*said)
        off = (said[0] * way[0] + said[1] * way[1]) / (size or 1)
        if off < -NEAR:
            # As far away as it was, and right where it says.
            far = math.hypot(*way) / size
            by = said[0] * far - way[0], said[1] * far - way[1]
            found.append((rule, by))
    return found


def _way(sketch: Sketch, place: Place, rule: Dimension) -> Spot | None:
    """The way from what is outside to what is in the sketch, as long as it is far. None
    if it isn't between those, or if there is nothing between them."""
    if rule.kind in {"angle", "radius"} or len(rule.items) != 2:
        return None
    if is_fixed(rule.items[0]) == is_fixed(rule.items[1]):
        return None
    own, other = sorted(rule.items, key=is_fixed)
    if "/" not in other:
        return None  # The origin and the axes never move.
    lines, rounds, at = segments(sketch), centers(sketch), place.points
    ends = [lines.get(it) for it in (own, other)]
    spots = [at.get(rounds.get(it, it)) for it in (own, other)]
    if ends[0] and ends[1]:
        spots[0] = at[ends[0][0]]
    if ends[1] and spots[0]:
        way = _from_line(at, ends[1], spots[0])
    elif ends[0] and spots[1]:
        x, y = _from_line(at, ends[0], spots[1])
        way = -x, -y
    elif spots[0] and spots[1]:
        (x, y), (ox, oy) = spots[0], spots[1]
        way = x - ox, y - oy
        if rule.kind == "horizontal":
            way = way[0], 0.0
        elif rule.kind == "vertical":
            way = 0.0, way[1]
    else:
        return None
    return way if math.hypot(*way) > NEAR else None


def _from_line(at: dict[str, Spot], line: Segment, spot: Spot) -> Spot:
    """The shortest way from a line to a point."""
    (ax, ay), (bx, by) = at[line[0]], at[line[1]]
    dx, dy = bx - ax, by - ay
    long = dx * dx + dy * dy or 1
    off = (dx * (spot[1] - ay) - dy * (spot[0] - ax)) / long
    return -dy * off, dx * off


def _own(place: Place) -> dict[str, Spot]:
    return {id: at for id, at in place.points.items() if not is_fixed(id)}
