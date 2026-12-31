"""What a sketch is tied to outside itself: edges, faces and corners that earlier steps
made, and their planes, axes and points.

A rebuild works out where each of them is in the sketch. For solving they then join the
sketch as ordinary points, lines and circles, except that nothing can move them.
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from everydaycad.format import WHOLE, goes_outside
from everydaycad.format_types import (
    Circle,
    Conic,
    Constraint,
    Dimension,
    Line,
    PairConstraint,
    Point,
    Sketch,
)
from everydaycad.placing import Triple
from everydaycad.relations import Spot, toward
from everydaycad.told import said_way

ABOUT = 0.866
"""The cosine of 30 degrees. The words for a way are at most 28 degrees from it."""


@dataclass(frozen=True)
class Fixed:
    """A point, or a line between two points, or a circle around one.

    With `WHOLE` after its name it is all of an edge: the ends of a line, the four poles
    of a cubic curve, the start, corner and end of a conic, or the center, start and end
    of an arc, going counter-clockwise.
    """

    points: Sequence[Spot]
    radius: float | None = None
    rho: float | None = None
    """Of a conic."""
    axes: tuple[Triple, Triple] | None = None
    """Which ways x and y of the sketch point in the document."""
    endless: bool = False
    """Whether it is a line that goes on forever, as a plane or an axis does. Then the
    two points are just places on it."""

    @property
    def is_point(self) -> bool:
        return self.radius is None and len(self.points) == 1

    @property
    def is_line(self) -> bool:
        return self.radius is None and self.rho is None and len(self.points) == 2


TOP = "|top"
"""After the name of all of a conic edge, the top of it. That says what its rho is,
wherever only the places of points are known."""


def top_of(points: Sequence[Spot], rho: float) -> Spot:
    (ax, ay), (cx, cy), (bx, by) = points
    x, y = (ax + bx) / 2, (ay + by) / 2
    return x + (cx - x) * rho, y + (cy - y) * rho


type Outside = Mapping[str, Fixed]
"""By the name that the sketch's constraints and dimensions use."""


def why_not_endless(rule: Constraint | Dimension, outside: Outside) -> str | None:
    """Why this can't be about a plane or an axis that is a line, if it can't."""
    for name in goes_outside(rule):
        if name not in outside or not outside[name].endless:
            continue
        called = f"{name} goes on forever, so"
        if rule.kind == "equal":
            return f"{called} nothing can be as long."
        if rule.kind == "midpoint" and rule.items[1] == name:
            return f"{called} it has no middle."
        if rule.kind == "symmetric" and name in rule.items:
            return f"{called} it can only be the line to mirror across."
    return None


def exact_way(rule: Dimension | PairConstraint) -> Triple:
    """The way that a side goes. The words only say it roughly, so if `toward` is still
    about the same side, that counts."""
    words = said_way(rule.side or "x")
    exact = rule.toward if isinstance(rule, PairConstraint) else None
    if exact and sum(a * b for a, b in zip(exact, words, strict=True)) > ABOUT:
        return exact
    return words


def with_outside(sketch: Sketch, outside: Outside) -> Sketch:
    """The sketch with those things in it, ready to solve.

    A constraint or dimension on anything that isn't in `outside` is left out. So when
    what it was tied to is gone, everything stays where it was drawn. One that can't be
    about something endless is left out too, as its two points mean nothing.
    """
    if not outside and not any(
        map(goes_outside, (*sketch.constraints, *sketch.dimensions))
    ):
        return sketch
    points, shapes = list(sketch.points), list(sketch.shapes)
    rhos: dict[str, float] = {}
    # Their ids aren't like those of a sketch, so nothing can be mixed up. That is also
    # why they can't be checked like the others.
    for name, fixed in outside.items():
        if fixed.radius is None and len(fixed.points) == 1:
            points.append(Point.model_construct(id=name, at=fixed.points[0]))
            continue
        ids = [f"{name}|{n}" for n in range(len(fixed.points))]
        points += [
            Point.model_construct(id=id, at=at)
            for id, at in zip(ids, fixed.points, strict=True)
        ]
        if fixed.rho is not None:
            top = top_of(fixed.points, fixed.rho)
            points.append(Point.model_construct(id=f"{name}{TOP}", at=top))
            rhos[name] = fixed.rho
        if name.endswith(WHOLE) and fixed.radius is None:
            continue  # Only its points are used.
        shapes.append(
            Line.model_construct(id=name, kind="line", start=ids[0], end=ids[1])
            if fixed.radius is None
            else Circle.model_construct(
                id=name, kind="circle", center=ids[0], radius=fixed.radius
            )
        )
    # Which side a dimension or tangent is on, as a point that is that way from the
    # origin.
    tangents = [it for it in sketch.constraints if it.kind == "tangent"]
    for rule in (*sketch.dimensions, *tangents):
        if rule.side is None or not outside.keys() >= goes_outside(rule):
            continue
        for name in goes_outside(rule):
            if axes := outside[name].axes:
                way = exact_way(rule)
                x, y = (sum(a * b for a, b in zip(way, it, strict=True)) for it in axes)
                id = toward(rule.id)
                points.append(Point.model_construct(id=id, at=(x, y)))
                break
    # How far a conic goes towards its corner is nothing to solve, so it is put in here.
    bows = {
        rule.items[0]: rhos[edge]
        for rule in sketch.constraints
        if rule.kind == "projected" and (edge := f"{rule.items[1]}{WHOLE}") in rhos
    }
    if bows:
        shapes = [
            shape.model_copy(update={"rho": bows[shape.id]})
            if isinstance(shape, Conic) and shape.id in bows
            else shape
            for shape in shapes
        ]
    found = {
        "points": points,
        "shapes": shapes,
        "constraints": [
            rule
            for rule in sketch.constraints
            if outside.keys() >= goes_outside(rule)
            and not why_not_endless(rule, outside)
        ],
        "dimensions": [
            rule for rule in sketch.dimensions if outside.keys() >= goes_outside(rule)
        ],
    }
    return sketch.model_copy(update=found)
