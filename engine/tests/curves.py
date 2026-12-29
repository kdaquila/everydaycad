"""Sketches with something held to a curve, and a check that it is.

The check walks along the curve as it is drawn, and knows nothing of the solver's sums.
"""

import cmath
import math
from collections.abc import Callable
from typing import override

from sketches import Drawing, Spot

from everydaycad.bending import PointType
from everydaycad.flat import Flat, line_up_handles, read_shapes
from everydaycad.format_types import Arc, Circle, Line, Sketch
from everydaycad.mirroring import keep_mirrored
from everydaycad.relations import Place


class Bends(Drawing):
    """A drawing that can have handles, types of points, and conics too."""

    def __init__(self) -> None:
        super().__init__()
        self.types: dict[str, PointType] = {}

    def take(self, other: Drawing) -> None:
        """Start with everything that is in another one."""
        self.points, self.shapes = other.points, other.shapes
        self.constraints, self.dimensions = other.constraints, other.dimensions

    def bend(
        self, start: str, end: str, first: Spot | None = None, last: Spot | None = None
    ) -> str:
        handles = {"start_handle": first, "end_handle": last}
        given = {name: at for name, at in handles.items() if at}
        return self._shape("s", "curve", start=start, end=end, **given)

    def conic(self, start: str, corner: str, end: str, rho: float | str = 0.5) -> str:
        return self._shape("k", "conic", start=start, corner=corner, end=end, rho=rho)

    def fix(self, *points: str) -> None:
        for id in points:
            x, y = self.points[id]
            for kind, at in (("horizontal", x), ("vertical", y)):
                self.size(kind, abs(at), "origin", id)

    @override
    def sketch(self) -> Sketch:
        sketch = super().sketch()
        for point in sketch.points:
            point.type = self.types.get(point.id, "corner")
        return sketch


def shapes_at(sketch: Sketch, place: Place) -> dict[str, Flat]:
    """Every shape as it is drawn, with its handles as the file would have them."""
    sketch = sketch.model_copy(deep=True)
    line_up_handles(sketch, place)
    places = {id: complex(*at) for id, at in place.points.items()}
    return read_shapes(keep_mirrored(sketch, places), place, guides=True)


def off_curve(sketch: Sketch, place: Place, point: str, curve: str) -> float:
    """How far a point is from a curve, ends and all."""
    shape, at = shapes_at(sketch, place)[curve], complex(*place.points[point])
    return _least(lambda t: abs(shape.at(t) - at))


def off_touch(sketch: Sketch, place: Place, other: str, curve: str) -> float:
    """How far a line, circle or arc is from touching a curve somewhere along it: how
    far apart they are there, and how far they turn from each other, in mm."""
    shape = shapes_at(sketch, place)[curve]
    thing = next(it for it in sketch.shapes if it.id == other)

    def off(t: float) -> float:
        at, way = shape.at(t), shape.way(t)
        if isinstance(thing, Line):
            a, b = (complex(*place.points[id]) for id in (thing.start, thing.end))
            gap, along = ((at - a) / (b - a)).imag * abs(b - a), b - a
        else:
            assert isinstance(thing, Arc | Circle)
            out = at - complex(*place.points[thing.center])
            gap, along = abs(out) - place.radii[other], out * 1j
        turned = math.remainder(cmath.phase(way) - cmath.phase(along), math.pi)
        return abs(gap) + 10 * abs(turned) if abs(way) > 1e-9 else math.inf

    return _least(off)


def bend_between(
    sketch: Sketch, place: Place, a: tuple[str, float], b: tuple[str, float]
) -> float:
    """The angle between the ways that two shapes go, in degrees from -180 to 180. Each
    is a shape, and where along it, from 0 to 1."""
    shapes = shapes_at(sketch, place)
    ways = [shapes[id].way(t) for id, t in (a, b)]
    return math.degrees(cmath.phase(ways[1] / ways[0]))


def _least(off: Callable[[float], float]) -> float:
    """The least of it from 0 to 1. First all along, and then finer around the best. If
    it misses that, it says too much and never too little, so no test passes by it."""
    low, high = 0.0, 1.0
    for steps in (200, *[20] * 15):
        step = (high - low) / steps
        best = min((low + step * n for n in range(steps + 1)), key=off)
        low, high = max(best - 2 * step, 0), min(best + 2 * step, 1)
    return off(best)
