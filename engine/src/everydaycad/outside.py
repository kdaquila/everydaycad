"""What a sketch is tied to outside itself: edges and faces that earlier steps made.

A rebuild works out where each of them is in the sketch. For solving they then join the
sketch as ordinary points, lines and circles, except that nothing can move them.
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from everydaycad.format import WHOLE, goes_outside
from everydaycad.format_types import Circle, Line, Point, Sketch
from everydaycad.relations import Spot


@dataclass(frozen=True)
class Fixed:
    """A point, or a line between two points, or a circle around one.

    With `WHOLE` after its name it is all of an edge: the ends of a line, the four poles
    of a cubic curve, or the center, start and end of an arc, going counter-clockwise.
    """

    points: Sequence[Spot]
    radius: float | None = None

    @property
    def is_point(self) -> bool:
        return self.radius is None and len(self.points) == 1


type Outside = Mapping[str, Fixed]
"""By the name that the sketch's constraints and dimensions use."""


def with_outside(sketch: Sketch, outside: Outside) -> Sketch:
    """The sketch with those things in it, ready to solve.

    A constraint or dimension on anything that isn't in `outside` is left out. So when
    what it was tied to is gone, everything stays where it was drawn.
    """
    if not outside and not any(
        map(goes_outside, (*sketch.constraints, *sketch.dimensions))
    ):
        return sketch
    points, shapes = list(sketch.points), list(sketch.shapes)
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
        if name.endswith(WHOLE) and fixed.radius is None:
            continue  # Only its points are used.
        shapes.append(
            Line.model_construct(id=name, kind="line", start=ids[0], end=ids[1])
            if fixed.radius is None
            else Circle.model_construct(
                id=name, kind="circle", center=ids[0], radius=fixed.radius
            )
        )
    found = {
        "points": points,
        "shapes": shapes,
        "constraints": [
            rule for rule in sketch.constraints if outside.keys() >= goes_outside(rule)
        ],
        "dimensions": [
            rule for rule in sketch.dimensions if outside.keys() >= goes_outside(rule)
        ],
    }
    return sketch.model_copy(update=found)
