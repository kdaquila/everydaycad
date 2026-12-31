"""Which side of something outside a sketch a distance is on.

A line or a point there can grow or move past the place where the sketch was drawn. So a
distance to it says which way it goes from there, by the axes of the document, in the
words that `told.py` has. `outside.py` puts that into the sketch, and `relations.py`
goes by it. `whichSide.ts` says it the same way in the page.

To a point, only a horizontal or vertical distance has a side. A plain one can go
anywhere around it, as a lever does, so there is no wrong side to be on.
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

STRAIGHT = {"horizontal", "vertical"}
SIDED = {"distance", "diameter", *STRAIGHT}
"""The dimensions that go one way or the other from something outside a sketch."""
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
            if rule.kind in STRAIGHT:
                found.append((rule, (-2 * way[0], -2 * way[1])))
                continue
            # As far away as it was, and right where it says.
            far = math.hypot(*way) / size
            by = said[0] * far - way[0], said[1] * far - way[1]
            found.append((rule, by))
    return found


def _way(sketch: Sketch, place: Place, rule: Dimension) -> Spot | None:
    """The shortest way from a line outside to what is in the sketch, as long as it is
    far, or how far along x or y it is from a point there. None if it isn't between
    those, or if there is nothing between them."""
    if rule.kind not in SIDED or len(rule.items) != 2:
        return None
    if is_fixed(rule.items[0]) == is_fixed(rule.items[1]):
        return None
    own, other = sorted(rule.items, key=is_fixed)
    lines, at = segments(sketch), place.points
    if "/" not in other:
        return None  # The origin and the axes never move.
    rounds = centers(sketch)
    spot = at.get(lines[own][0] if own in lines else rounds.get(own, own))
    if rule.kind in STRAIGHT:
        there = at.get(rounds.get(other, other))
        if not spot or not there:
            return None
        x, y = spot[0] - there[0], spot[1] - there[1]
        way = (x, 0.0) if rule.kind == "horizontal" else (0.0, y)
        return way if math.hypot(*way) > NEAR else None
    if other not in lines:
        return None
    way = _from_line(at, lines[other], spot) if spot else (0.0, 0.0)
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
