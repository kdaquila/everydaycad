"""What a change did to the steps that it wasn't about, by comparing two rebuilds.

`web/src/model/effects.ts` does the same for the app.
"""

import math
from collections.abc import Set
from dataclasses import dataclass, field
from typing import TYPE_CHECKING

from everydaycad.format import Problem
from everydaycad.format_types import EcadDocument, Extrude

if TYPE_CHECKING:
    from build123d import Axis, Plane, Vector

    from everydaycad.rebuild import Rebuild

SAME = 1e-5  # mm, and for directions. Less than this is rounding.


@dataclass(frozen=True)
class Effects:
    """What a change did to the rest of the model."""

    moved: list[str] = field(default_factory=list)
    """The sketches, planes, axes, points and UCSs that are somewhere else now."""
    reshaped: list[str] = field(default_factory=list)
    """The other parts with an extrude that goes up to whatever comes next, if that is
    something else now."""
    broken: list[Problem] = field(default_factory=list)
    """What is wrong now and wasn't before."""


def compare_builds(
    before: "Rebuild",
    after: "Rebuild",
    document: EcadDocument,
    parts: Set[str] = frozenset(),
) -> Effects:
    """What is different in this document, which is the one from after the change.
    `parts` are those whose shape was changed on purpose."""
    known = {(problem.where, problem.message) for problem in before.problems}
    there = {problem.where for problem in before.problems}
    here = f"documents/{document.id}/"
    return Effects(
        moved=[
            step.id for step in document.steps if _has_moved(before, after, step.id)
        ],
        reshaped=[
            part.id
            for part in document.parts
            if part.id not in parts
            and any(
                isinstance(step, Extrude)
                and step.part == part.id
                and step.extent.kind == "next"
                for step in document.steps
            )
            and _is_reshaped(before, after, part.id)
        ],
        broken=[
            problem
            for problem in after.problems
            if problem.where.startswith(here)
            and (problem.where, problem.message) not in known
            and problem.where not in there
        ],
    )


def _has_moved(before: "Rebuild", after: "Rebuild", id: str) -> bool:
    if id in before.places and id in after.places:
        return _is_other_plane(before.places[id].plane, after.places[id].plane)
    for was, now in ((before.planes, after.planes), (before.ucs, after.ucs)):
        if id in was and id in now:
            return _is_other_plane(was[id], now[id])
    if id in before.axes and id in after.axes:
        return _is_other_line(before.axes[id], after.axes[id])
    if id in before.points and id in after.points:
        return _is_apart(before.points[id], after.points[id])
    return False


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


def _is_reshaped(before: "Rebuild", after: "Rebuild", part: str) -> bool:
    from everydaycad.measure import volume

    if part not in before.parts or part not in after.parts:
        return False
    was, now = before.parts[part].shape, after.parts[part].shape
    boxes = was.bounding_box(), now.bounding_box()
    return (
        _is_apart(boxes[0].min, boxes[1].min)
        or _is_apart(boxes[0].max, boxes[1].max)
        or abs(volume(was) - volume(now)) > 1e-4
    )
