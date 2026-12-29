"""Where a joint is and which way it points, in numbers for other programs.

All of it is in mm and in the document's own directions, with the parts where they are
now. The signs are those of `Joint.angle` and `Joint.distance`. The glTF file takes its
hinges from the same places, by way of `turning_axis` and `Assembly.stops_at`.
"""

import math
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Literal

import numpy as np
from numpy.typing import NDArray

from everydaycad.assembling import Assembly, Seats, frame_of, seat_of, turning_axis
from everydaycad.format_types import CustomJoint, OtherJoint, Relationship, Revolute
from everydaycad.freeing import WAYS, free_in
from everydaycad.joints import SLIDE, Frame, Tie, TieKind
from everydaycad.placing import Placing, Triple

type SideKind = Literal["flat", "line", "point", "way"]


@dataclass(frozen=True)
class JointSide:
    """The place of a joint on one of its two parts. It moves along with that part."""

    at: Triple
    x: Triple
    y: Triple
    z: Triple


@dataclass(frozen=True)
class JointWhere:
    """Where a joint is now, in mm and degrees.

    From here, the second part can turn around a line through `at` that goes along
    `axis`, and slide along `slides`, which stay with the first part.
    """

    at: Triple
    """The point it sits at, which is that of the second part. The two parts have it in
    common, unless the joint slides."""
    first: JointSide
    """The place on the first part. Angles and distances are measured from it."""
    second: JointSide
    """The place on the second part. At angle 0 it points the same way as the first."""
    axis: Triple | None
    """What the second part turns around. Seen with this pointing at you, a larger angle
    is counterclockwise. None if it can't turn, or if it turns every way, as a ball."""
    slides: tuple[Triple, ...]
    """The directions that the second part can slide along. A joint with a `distance`
    has one, and the distance grows that way."""
    limits: tuple[float, float] | None
    """The lowest and the highest angle, or None if nothing stops it."""
    slide_limits: tuple[float | None, float | None] | None
    """The same for the distance. One of the two is None if it only stops one way."""


@dataclass(frozen=True)
class RelationshipSide:
    """What a relationship is on, on one of its two parts."""

    kind: SideKind
    """"way" if only its direction counts, as for an angle."""
    at: Triple
    """A point of it. Flat things and lines go on from there without an end."""
    way: Triple | None
    """The way that something flat faces, or that a line goes. None for a point."""


@dataclass(frozen=True)
class RelationshipWhere:
    """What a relationship holds, and where that is now, in mm and degrees. Its offset
    and `reverse` are in the two sides already."""

    holds: TieKind
    """What is true of the two sides, such as "flush" or "point-on-line"."""
    first: RelationshipSide
    second: RelationshipSide
    angle: float | None
    """The angle that it keeps between both ways, if that isn't 0. Between something
    flat and a line, that isn't the one of the relationship, which counts from flat."""
    apart: float | None
    """How far apart it keeps two lines, for "touching"."""


def where_joint(
    joint: Revolute | OtherJoint | CustomJoint, assembly: Assembly, seats: Seats
) -> JointWhere:
    """The joint has to hold, or this would be a place where it isn't."""
    on = [frame_of(seat) for seat in seats[joint.id]]
    now = [assembly.placings[id] for id in joint.parts]
    first, second = map(_side, on, now)
    axis = turning_axis(joint, on[0])
    slides = [on[0].ways[:, WAYS.index(way)] for way in free_in(joint)[0]]
    if joint.kind in SLIDE:  # The one that its distance is measured along.
        slides = [seat_of(joint, on[0]).ways[:, SLIDE[joint.kind]]]
    slide_limits = assembly.stops_at(joint.id, "distance")
    return JointWhere(
        second.at,
        first,
        second,
        None if axis is None else _way(now[0], axis),
        tuple(_way(now[0], way) for way in slides),
        assembly.stops_at(joint.id, "angle"),
        slide_limits and (_end(slide_limits[0]), _end(slide_limits[1])),
    )


def where_relationship(
    joint: Relationship, assembly: Assembly, seats: Seats, tie: Tie
) -> RelationshipWhere:
    sides: list[RelationshipSide] = []
    kinds = KINDS[tie.kind][:: -1 if tie.swaps else 1]
    for id, seat, kind in zip(joint.parts, seats[joint.id], kinds, strict=True):
        side = _side(frame_of(seat), assembly.placings[id])
        way = None if kind == "point" else side.z
        sides.append(RelationshipSide(kind, side.at, way))
    angle = None if tie.lean is None else round(math.degrees(tie.lean), 9)
    return RelationshipWhere(tie.kind, sides[0], sides[1], angle, tie.away)


KINDS: dict[TieKind, tuple[SideKind, SideKind]] = {
    "flush": ("flat", "flat"),
    "in-line": ("line", "line"),
    "point": ("point", "point"),
    "point-on-line": ("line", "point"),
    "point-on-flat": ("flat", "point"),
    "line-on-flat": ("flat", "line"),
    "parallel": ("way", "way"),
    "leaning": ("way", "way"),
    "touching": ("line", "line"),
}
"""What the two sides are: first the one that it is measured from."""


def _side(on: Frame, now: Placing) -> JointSide:
    x, y, z = (_way(now, way) for way in on.ways.T)
    return JointSide(_rounded(now.point(on.at.tolist()), 9), x, y, z)


def _way(now: Placing, way: NDArray[np.float64]) -> Triple:
    return _rounded(now.way(way.tolist()), 12)


def _end(limit: float) -> float | None:
    return limit if math.isfinite(limit) else None


def _rounded(numbers: Iterable[float], places: int) -> Triple:
    """Without the last digits, which are only rounding, and without -0."""
    x, y, z = (round(float(each), places) + 0.0 for each in numbers)
    return x, y, z
