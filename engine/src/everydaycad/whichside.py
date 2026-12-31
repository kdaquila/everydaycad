"""Which side of something outside a sketch a distance or a tangent is on.

A line or a point there can grow or move past the place where the sketch was drawn. So a
distance to it says which way it goes from there, by the axes of the document, in the
words that `told.py` has. `outside.py` puts that into the sketch, and `relations.py`
goes by it. `whichSide.ts` says it the same way in the page.

To a point, only a horizontal or vertical distance has a side. A plain one can go
anywhere around it, as a lever does, so there is no wrong side to be on.

A tangent has a side too, whatever it touches. From a line it is the way to the center
of something round, or the way that a curve bends away from it. From something round it
is the way from its center to the line, to the place where a curve touches it, or to
the center of the other round one. That one also says whether it touches from the
outside, lies inside or goes around. It can roll along, but not to the other side while
nobody changes the sketch: `let_go` is for when someone does. Two answers can both be on
the side that the words say, so `toward` has the exact way, and the nearest one counts.
"""

import math
from collections.abc import Collection
from dataclasses import dataclass, replace
from typing import Literal

from everydaycad.format_types import (
    Conic,
    Constraint,
    Curve,
    Dimension,
    PairConstraint,
    Sketch,
)
from everydaycad.outside import Outside, with_outside
from everydaycad.placing import Triple
from everydaycad.relations import (
    Place,
    Segment,
    SketchError,
    Spot,
    centers,
    drawn,
    is_fixed,
    items_of,
    points_of,
    segments,
    toward,
)
from everydaycad.told import along, said_way

type Rule = Constraint | Dimension
type Touches = Literal["outside", "inside", "around"]

STRAIGHT = {"horizontal", "vertical"}
SIDED = {"distance", "diameter", *STRAIGHT}
"""The dimensions that go one way or the other from something outside a sketch."""
NEAR = 1e-5
"""Closer than this, in mm, it is on neither side."""
STEPS = 200
"""In how many parts a curve is looked at, to find where it touches something."""
ROUGHLY = 1e-4
"""How far the exact way can be from what the words say, and still need no saying."""
FLAT = 0.1
"""How much of the way along a curve can go away from what it touches at its end."""


@dataclass(frozen=True)
class Said:
    """What a dimension or a tangent says about where it is."""

    side: str | None = None
    """None if it is on neither."""
    touches: Touches | None = None
    toward: Triple | None = None
    """The exact way, if the side is only roughly that."""


def has_side(rule: Rule) -> bool:
    """Whether this is of a kind that can say a side, if it goes outside."""
    is_sized = isinstance(rule, Dimension) and rule.kind in SIDED
    return is_sized or rule.kind == "tangent"


def sides_in(sketch: Sketch, outside: Outside, place: Place) -> dict[str, Said]:
    """What each dimension and tangent that goes outside should say, when everything is
    at these places. Those that need nothing aren't there."""
    full = with_outside(sketch, outside)
    # Only the sketch has to be somewhere else.
    points = {point.id: point.at for point in full.points}
    radii = drawn(full).radii | place.radii
    all = replace(place, points={**place.points, **points, **_own(place)}, radii=radii)
    axes = next((it.axes for it in outside.values() if it.axes), None)
    if axes is None:
        return {}
    found: dict[str, Said] = {}
    for rule in (*full.dimensions, *full.constraints):
        side = toward = None
        if way := _way(full, all, rule):
            size = math.hypot(*way)
            x, y, z = (
                (way[0] * a + way[1] * b) / size for a, b in zip(*axes, strict=True)
            )
            side = along((x, y, z))
            if _is_around(full, rule):
                exact = round(x, 4) + 0.0, round(y, 4) + 0.0, round(z, 4) + 0.0
                words = zip(exact, said_way(side), strict=True)
                toward = exact if any(abs(a - b) > ROUGHLY for a, b in words) else None
        said = Said(side, _touching(full, all, rule), toward)
        if said != Said():
            found[rule.id] = said
    return found


def on_wrong_side(sketch: Sketch, place: Place) -> SketchError | None:
    """What is wrong with these places, if something isn't on the side it says."""
    for rule in sketch.constraints:
        if isinstance(rule, PairConstraint) and _is_swapped(sketch, place, rule):
            message = (
                f'{rule.id} says "{rule.touches}", and these sizes don\'t allow that.'
            )
            plain = "These two can't touch the way they did, with these sizes."
            return SketchError(message, [rule.id], plain=plain)
    for rule, _ in _astray(sketch, place, -NEAR):
        said = f'the side it says, which is "{getattr(rule, "side", None)}"'
        if rule.kind == "tangent":
            what = "what it touches"
            hint = " Make it tangent again where it should be, or change its side."
        else:
            what, hint = "what it measures to", ""
        message = f"{rule.id} can't stay on {said} of {what}.{hint}"
        plain = f"This can't stay on its side of {what}."
        return SketchError(message, [rule.id], plain=plain)
    return None


def brought_over(sketch: Sketch, place: Place, *, alone: bool = False) -> Place | None:
    """Where the sketch could start, with what isn't on the side it says moved there. A
    tangent goes right to where it touches. All that hangs together with it goes along,
    or only the shape itself if it goes `alone`. None if nothing has to move."""
    points = dict(place.points)
    moved: set[str] = set()
    for rule, (x, y) in _astray(sketch, place, NEAR):
        pair = _pair(rule)
        if pair is None or math.hypot(x, y) <= NEAR:
            continue
        group = _hanging(sketch, pair[0], alone=alone)
        if group & moved:
            continue  # The next time.
        moved |= group
        for id in group & points.keys():
            points[id] = points[id][0] + x, points[id][1] + y
    return replace(place, points=points) if moved else None


def _hanging(sketch: Sketch, id: str, *, alone: bool) -> set[str]:
    """What moves along with something: its points and its drawing, and if it isn't
    `alone` also all that shapes and constraints tie to that."""
    drawn_as: dict[str, set[str]] = {}
    groups: list[set[str]] = []
    for shape in sketch.shapes:
        if is_fixed(shape.id):
            continue
        ids = {shape.id, *points_of(shape)}
        if not alone or shape.id == id:
            groups.append(ids)
        if shape.drawing is not None:
            drawn_as.setdefault(shape.drawing, set()).update(ids)
    groups += drawn_as.values()
    if not alone:
        rules = (*sketch.constraints, *sketch.dimensions)
        groups += [{it for it in items_of(rule) if not is_fixed(it)} for rule in rules]
    tied = {id}
    while near := [group for group in groups if group & tied]:
        groups = [group for group in groups if not group & tied]
        tied = tied.union(*near)
    return tied


def off_course(sketch: Sketch, place: Place) -> float:
    """How far the worst tangent to something round is from the way that it says. It is
    0 if they all are right there, and 2 for one on the opposite side."""
    worst = 0.0
    for rule in sketch.constraints:
        said = place.points.get(toward(rule.id))
        if not said or not any(said) or not _is_around(sketch, rule):
            continue
        way = _way(sketch, place, rule)
        if way:
            size = math.hypot(*said) * math.hypot(*way)
            worst = max(worst, 1 - _dot(said, way) / size)
    return worst


def _is_around(sketch: Sketch, rule: Rule) -> bool:
    """Whether this is a tangent to something round outside."""
    pair = _pair(rule) if rule.kind == "tangent" else None
    return pair is not None and pair[1] in centers(sketch)


def let_go(sketch: Sketch) -> Sketch | None:
    """The sketch with tangents that can go all around what they touch, as someone wants
    to change something in it. None if there are none that say a side."""
    lines = segments(sketch)

    def is_loose(rule: Constraint) -> bool:
        # From a line it can't roll to the other side.
        return (
            isinstance(rule, PairConstraint)
            and rule.kind == "tangent"
            and rule.side is not None
            and not any(it in lines and "/" in it for it in rule.items)
        )

    if not any(map(is_loose, sketch.constraints)):
        return None
    rules = [
        it.model_copy(update={"side": None, "toward": None}) if is_loose(it) else it
        for it in sketch.constraints
    ]
    return sketch.model_copy(update={"constraints": rules})


def _astray(
    sketch: Sketch, place: Place, least: float
) -> Collection[tuple[Rule, Spot]]:
    """What is less than this far on the side it says, with how far to move it to put
    that right. If `least` is above 0, that is every tangent, as one that is far away on
    its side doesn't touch either."""
    found: list[tuple[Rule, Spot]] = []
    for rule in (*sketch.dimensions, *sketch.constraints):
        said = place.points.get(toward(rule.id))
        size = math.hypot(*said) if said else 0
        if not said or not size:
            continue
        said = said[0] / size, said[1] / size
        if rule.kind == "tangent":
            by = _back(sketch, place, rule, said, least)
            if by:
                found.append((rule, by))
            continue
        way = _way(sketch, place, rule)
        if not way or _dot(said, way) >= -NEAR:
            continue
        if rule.kind in STRAIGHT:
            found.append((rule, (-2 * way[0], -2 * way[1])))
            continue
        # As far away as it was, and right where it says.
        far = math.hypot(*way)
        found.append((rule, (said[0] * far - way[0], said[1] * far - way[1])))
    return found


def _back(
    sketch: Sketch, place: Place, rule: Rule, said: Spot, least: float
) -> Spot | None:
    """How far to move the sketch to bring a tangent to its side, if it isn't there."""
    pair = _pair(rule)
    if pair is None:
        return None
    own, other = pair
    lines, rounds = segments(sketch), centers(sketch)
    if own not in lines and own not in rounds and other in lines:
        # A curve bends the same way wherever it is. So it has to touch elsewhere.
        spots = _touches_at(sketch, place, own, other)
        if least > 0 and (fine := [it for it in spots if _dot(it.bends, said) > 0]):
            return -fine[0].way[0], -fine[0].way[1]
        if not spots or _dot(spots[0].bends, said) >= 0:
            return None
        better = next((it for it in spots if _dot(it.bends, said) > 0), None)
        return (-better.way[0], -better.way[1]) if better else (0.0, 0.0)
    way = _way(sketch, place, rule) or (0.0, 0.0)
    if least < 0 and _dot(said, way) >= least:
        return None
    if least < 0 and _is_within(rule) and math.hypot(*way) <= NEAR:
        return None  # around the same center
    far = math.hypot(*way)
    if other in rounds:
        far = place.radii[other]
        if own in rounds:
            mine = place.radii[own]
            far = abs(far - mine) if _is_within(rule) else far + mine
    elif own in rounds:
        far = place.radii[own]
    return said[0] * far - way[0], said[1] * far - way[1]


def _is_within(rule: Rule) -> bool:
    return isinstance(rule, PairConstraint) and rule.touches in {"inside", "around"}


def _touching(sketch: Sketch, place: Place, rule: Rule) -> Touches | None:
    """How a circle or arc touches a round thing outside. None if that isn't clear."""
    pair, rounds = _pair(rule), centers(sketch)
    if pair is None or rule.kind != "tangent" or not rounds.keys() >= {*pair}:
        return None
    own, other = (place.radii[id] for id in pair)
    a, b = (place.points[rounds[id]] for id in pair)
    apart = math.dist(a, b)
    # `relations.py` goes by the same.
    if abs(apart - (own + other)) <= abs(apart - abs(own - other)):
        return "outside"
    if abs(own - other) <= NEAR:
        return None
    return "around" if own > other else "inside"


def _is_swapped(sketch: Sketch, place: Place, rule: PairConstraint) -> bool:
    """Whether the smaller of two circles is around the bigger one. Where they touch at
    a point, nothing else says that it isn't."""
    pair = _pair(rule)
    if pair is None or not _is_within(rule):
        return False
    if not centers(sketch).keys() >= {*pair}:
        return False
    own, other = (place.radii[id] for id in pair)
    return (own - other) * (1 if rule.touches == "around" else -1) < -NEAR


def _pair(rule: Rule) -> tuple[str, str] | None:
    """What is in the sketch, and what is outside. None if it isn't between those."""
    if len(rule.items) != 2:
        return None
    if is_fixed(rule.items[0]) == is_fixed(rule.items[1]):
        return None
    own, other = sorted(rule.items, key=is_fixed)
    # The origin and the axes never move.
    return (own, other) if "/" in other else None


def _way(sketch: Sketch, place: Place, rule: Rule) -> Spot | None:
    """The shortest way from a line outside to what is in the sketch, as long as it is
    far, or how far along x or y it is from a point there. None if it isn't between
    those, or if there is nothing between them. For a tangent, see the top."""
    pair = _pair(rule) if has_side(rule) else None
    if pair is None:
        return None
    own, other = pair
    lines, at = segments(sketch), place.points
    rounds = centers(sketch)
    spot = at.get(lines[own][0] if own in lines else rounds.get(own, own))
    there = at.get(rounds.get(other, other))
    way = 0.0, 0.0
    if rule.kind == "tangent":
        if own in lines and there:
            x, y = _from_line(at, lines[own], there)
            way = -x, -y
        elif own in rounds and spot:
            if other in lines:
                way = _from_line(at, lines[other], spot)
            elif there:
                way = spot[0] - there[0], spot[1] - there[1]
        elif spots := _touches_at(sketch, place, own, other):
            way = spots[0].bends if other in lines else spots[0].way
            return way if any(way) else None
    elif rule.kind in STRAIGHT:
        if spot and there:
            x, y = spot[0] - there[0], spot[1] - there[1]
            way = (x, 0.0) if rule.kind == "horizontal" else (0.0, y)
    elif other in lines and spot:
        way = _from_line(at, lines[other], spot)
    return way if math.hypot(*way) > NEAR else None


@dataclass(frozen=True)
class _Touch:
    """A place where a curve runs along something outside."""

    off: float
    """How far it still is from it, in mm."""
    way: Spot
    """From there: from the nearest place on a line, or the middle of a round thing."""
    bends: Spot
    """The way that the curve bends there, seen from a line. Its length says nothing."""


def _touches_at(sketch: Sketch, place: Place, own: str, other: str) -> list[_Touch]:
    """Where a curve or conic runs along a line or something round, the nearest first.
    `whichSide.ts` looks for them in the same way."""
    # Those need `flat.py`, which needs `relations.py`.
    from everydaycad.tracks import along as along_curve
    from everydaycad.tracks import track_of

    shape = next((it for it in sketch.shapes if it.id == own), None)
    lines, rounds = segments(sketch), centers(sketch)
    if not isinstance(shape, Curve | Conic):
        return []
    track = track_of(sketch, place.points, own, place.rhos.get(own, 0.5))
    spots = [(it.real, it.imag) for it in along_curve(track, place.points, STEPS)]
    if other in lines:
        ways = [_from_line(place.points, lines[other], spot) for spot in spots]
        (ax, ay), (bx, by) = (place.points[id] for id in lines[other])
        long = math.dist((ax, ay), (bx, by)) or 1
        left = (ay - by) / long, (bx - ax) / long
        offs = [_dot(way, left) for way in ways]
    elif other in rounds:
        cx, cy = place.points[rounds[other]]
        ways = [(x - cx, y - cy) for x, y in spots]
        left = 0.0, 0.0
        offs = [math.hypot(*way) - place.radii[other] for way in ways]
    else:
        return []
    found: list[_Touch] = []
    for n, off in enumerate(offs):
        near = [it for it in (n - 1, n + 1) if 0 <= it <= STEPS]
        rises = [offs[it] - off for it in near]
        if len(near) == 2:
            is_level = rises[0] * rises[1] >= 0 and any(rises)
        else:
            is_level = abs(rises[0]) <= FLAT * math.dist(spots[near[0]], spots[n])
        if is_level:
            bend = sum(rises)
            found.append(_Touch(abs(off), ways[n], (left[0] * bend, left[1] * bend)))
    return sorted(found, key=lambda it: it.off)


def _dot(a: Spot, b: Spot) -> float:
    return a[0] * b[0] + a[1] * b[1]


def _from_line(at: dict[str, Spot], line: Segment, spot: Spot) -> Spot:
    """The shortest way from a line to a point."""
    (ax, ay), (bx, by) = at[line[0]], at[line[1]]
    dx, dy = bx - ax, by - ay
    long = dx * dx + dy * dy or 1
    off = (dx * (spot[1] - ay) - dy * (spot[0] - ax)) / long
    return -dy * off, dx * off


def _own(place: Place) -> dict[str, Spot]:
    return {id: at for id, at in place.points.items() if not is_fixed(id)}
