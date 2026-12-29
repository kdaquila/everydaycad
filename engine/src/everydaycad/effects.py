"""What a change did to the steps that it wasn't about, by comparing two rebuilds.

`web/src/model/effects.ts` does the same for the app.
"""

import math
from collections.abc import Set
from dataclasses import dataclass, field
from typing import TYPE_CHECKING

from everydaycad.format import Problem
from everydaycad.format_types import EcadDocument, Extrude, Insert
from everydaycad.relations import is_fixed

if TYPE_CHECKING:
    from build123d import Axis, Plane, Vector

    from everydaycad.rebuild import Rebuild

SAME = 1e-5  # mm, and for directions. Less than this is rounding.
SOLVED = 1e-4  # mm. The solver doesn't come closer than this every time.


@dataclass(frozen=True)
class Effects:
    """What a change did to the rest of the model."""

    moved: list[str] = field(default_factory=list)
    """The sketches, planes, axes, points and UCSs that are somewhere else now."""
    reshaped: list[str] = field(default_factory=list)
    """The other parts that have another shape now, such as one with an extrude that
    goes up to a face that moved."""
    broken: list[Problem] = field(default_factory=list)
    """What is wrong now and wasn't before, also with copies of its parts."""


def compare_builds(
    before: "Rebuild",
    after: "Rebuild",
    document: EcadDocument,
    parts: Set[str] = frozenset(),
    sketch: str | None = None,
) -> Effects:
    """What is different in this document, which is the one from after the change.
    `parts` are those whose shape was changed on purpose, which counts for their copies
    too, and `sketch` is the one whose lines were."""
    meant, size = set(parts), -1
    while size != len(meant):
        size = len(meant)
        meant |= {
            step.part
            for step in document.steps
            if isinstance(step, Insert) and step.original in meant
        }
    known = {(problem.where, problem.message) for problem in before.problems}
    there = {problem.where for problem in before.problems}
    reaching = {
        step.part
        for step in document.steps
        if isinstance(step, Extrude) and step.extent.kind in {"next", "face"}
    }
    return Effects(
        moved=[
            step.id
            for step in document.steps
            if step.id != sketch and _has_moved(before, after, step.id)
        ],
        reshaped=[
            part.id
            for part in document.parts
            if part.id not in meant
            and _is_reshaped(before, after, part.id, reaches=part.id in reaching)
        ],
        broken=[
            problem
            for problem in after.problems
            if (problem.where, problem.message) not in known
            and problem.where not in there
        ],
    )


def _has_moved(before: "Rebuild", after: "Rebuild", id: str) -> bool:
    if id in before.places and id in after.places:
        was, now = before.places[id], after.places[id]
        return _is_other_plane(was.plane, now.plane) or _are_apart(before, after, id)
    for was, now in ((before.planes, after.planes), (before.ucs, after.ucs)):
        if id in was and id in now:
            return _is_other_plane(was[id], now[id])
    if id in before.axes and id in after.axes:
        return _is_other_line(before.axes[id], after.axes[id])
    if id in before.points and id in after.points:
        return _is_apart(before.points[id], after.points[id])
    return False


def _are_apart(before: "Rebuild", after: "Rebuild", id: str) -> bool:
    """Whether a sketch has its points or circles somewhere else, as when it is tied to
    an edge that moved."""
    if id not in before.sketches or id not in after.sketches:
        return False
    was, now = before.sketches[id].solved, after.sketches[id].solved
    return any(
        math.dist(at, now.points[point]) > SOLVED
        for point, at in was.points.items()
        if point in now.points and not is_fixed(point)
    ) or any(
        abs(radius - now.radii[shape]) > SOLVED
        for shape, radius in was.radii.items()
        if shape in now.radii and not is_fixed(shape)
    )


def _is_apart(a: "Vector", b: "Vector") -> bool:
    return math.dist(tuple(a), tuple(b)) > SAME


def _is_other_plane(a: "Plane", b: "Plane") -> bool:
    return (
        _is_apart(a.origin, b.origin)
        or _is_apart(a.x_dir, b.x_dir)
        or _is_apart(a.z_dir, b.z_dir)
    )


def _is_other_line(a: "Axis", b: "Axis") -> bool:
    """An axis goes on for ever, so sliding along itself changes nothing."""
    between = b.position - a.position
    return _is_apart(a.direction, b.direction) or (
        between.cross(a.direction).length > SAME
    )


def _is_reshaped(
    before: "Rebuild", after: "Rebuild", part: str, *, reaches: bool
) -> bool:
    """A part that only moved along with what it is on keeps its volume. One that goes
    up to something can change without that, so there the outside counts too."""
    from everydaycad.measure import volume

    if part not in before.parts or part not in after.parts:
        return False
    was, now = before.parts[part].shape, after.parts[part].shape
    size = volume(was)
    if abs(size - volume(now)) > max(1e-4, 1e-7 * size):
        return True
    boxes = was.bounding_box(), now.bounding_box()
    return reaches and (
        _is_apart(boxes[0].min, boxes[1].min) or _is_apart(boxes[0].max, boxes[1].max)
    )
