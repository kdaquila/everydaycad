"""Copies of points and shapes, and what turns along with them. Only edits data."""

import math
from collections import Counter
from collections.abc import Callable, Container, Iterable, Sequence

from everydaycad.format_types import (
    Curve,
    PolygonConstraint,
    Shape,
    Sketch,
    SymmetryConstraint,
)
from everydaycad.relations import ENDS, Spot, points_of, with_drawings


def add_copy(
    sketch: Sketch,
    items: Sequence[str],
    by: Spot,
    new_id: Callable[[str], str],
    into: Sketch | None = None,
) -> dict[str, str]:
    """Add a copy of these points and shapes, shifted by this much. Gives back the new
    id for each old one.

    Constraints and dimensions that are all about them come along. Ties to anything else
    don't, and neither do names, as those have to say which one is meant. A copy of all
    of a drawing is a drawing of its own, and of some of it isn't one. `new_id` makes
    an id with this prefix that the sketch doesn't have yet. The copy can go `into`
    another sketch.
    """
    into = into or sketch
    shapes = [shape for shape in sketch.shapes if shape.id in items]
    mine = {*items, *(id for shape in shapes for id in points_of(shape))}
    for rule in sketch.constraints:
        # The middle of a polygon belongs to it.
        is_polygon = isinstance(rule, PolygonConstraint)
        if is_polygon and rule.center and mine.issuperset(rule.items):
            mine.add(rule.center)
    ids: dict[str, str] = {}

    def follow(old: str) -> str:
        ids[old] = new_id(old.rstrip("0123456789"))
        return ids[old]

    for point in [point for point in sketch.points if point.id in mine]:
        x, y = point.at
        at = (round(x + by[0], 6), round(y + by[1], 6))
        copy = point.model_copy(update={"id": follow(point.id), "at": at})
        into.points.append(copy)
    drawings = _names_of_copies(sketch, shapes, into)
    for shape in shapes:
        ends = {end: ids[getattr(shape, end)] for end in ENDS if hasattr(shape, end)}
        update = {"id": follow(shape.id), "name": None, **ends}
        update["drawing"] = drawings.get(shape.drawing or "")
        into.shapes.append(shape.model_copy(update=update))
    for rule in list(sketch.constraints):
        about: dict[str, str] = {}
        if isinstance(rule, SymmetryConstraint):
            about = {"about": rule.about}
        if isinstance(rule, PolygonConstraint) and rule.center in ids:
            about = {"center": rule.center}
        if not ids.keys() >= {*rule.items, *about.values()}:
            continue
        update: dict[str, object] = {name: ids[id] for name, id in about.items()}
        update |= {"id": follow(rule.id), "items": _alike(rule.items, ids)}
        into.constraints.append(rule.model_copy(update=update))
    for size in list(sketch.dimensions):
        if ids.keys() >= set(size.items):
            update = {"id": follow(size.id), "items": _alike(size.items, ids)}
            into.dimensions.append(size.model_copy(update=update))
    return ids


def _names_of_copies(
    sketch: Sketch, shapes: Sequence[Shape], into: Sketch
) -> dict[str, str]:
    """What to call the copy of each drawing that is copied whole."""
    count = Counter(shape.drawing for shape in shapes if shape.drawing is not None)
    all = Counter(shape.drawing for shape in sketch.shapes)
    names: dict[str, str] = {}
    for name, many in count.items():
        if many == all[name]:
            taken = [*(shape.drawing for shape in into.shapes), *names.values()]
            names[name] = free_name(taken, name)
    return names


def free_name(taken: Container[str | None], name: str) -> str:
    """The same name for a drawing, or with a number after it if that is taken."""
    number, free = 2, name
    while free in taken:
        number, free = number + 1, f"{name} {number}"
    return free


def _alike(items: Iterable[str], ids: dict[str, str]) -> object:
    """The same kind of list, with the new ids."""
    found = [ids[id] for id in items]
    return tuple(found) if isinstance(items, tuple) else found


def turn_along(sketch: Sketch, items: Sequence[str], angle: float) -> None:
    """Turn the handles of curves and the labels of dimensions along with these, by an
    angle in radians. All of a drawing turns if some of it does.

    Where two handles have to stay in line, the one of a curve that stays behind turns
    too.
    """
    items = with_drawings(sketch, items)
    mine = set(items)
    for shape in sketch.shapes:
        if shape.id in mine:
            mine.update(points_of(shape))
    in_line = {
        point.id
        for point in sketch.points
        if point.id in mine and point.type in {"symmetric", "smooth"}
    }
    cos, sin = math.cos(angle), math.sin(angle)

    def turned(handle: Spot | None) -> Spot | None:
        if handle is None:
            return None
        x, y = handle
        return round(cos * x - sin * y, 6), round(sin * x + cos * y, 6)

    for size in sketch.dimensions:
        if size.kind not in {"horizontal", "vertical"} and mine.issuperset(size.items):
            size.label = turned(size.label)
    for shape in sketch.shapes:
        if not isinstance(shape, Curve):
            continue
        if shape.id in mine or shape.start in in_line:
            shape.start_handle = turned(shape.start_handle)
        if shape.id in mine or shape.end in in_line:
            shape.end_handle = turned(shape.end_handle)
