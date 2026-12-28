"""What a relationship between two parts holds, by what it is on.

Its sides can be flat, straight, round, or a point. Whatever the mix, it comes down to
two places and one way to hold them to each other, as a joint does. The offset, and
which way the two face, are in those places already.
"""

import math
from dataclasses import dataclass

from build123d import Axis, Plane, Vector

from everydaycad.joints import Tie, TieKind
from everydaycad.places import NoPlace, across

type Thing = Plane | Axis | Vector
"""Something flat, a line, or a point."""

NEEDS_FLAT = "An offset is measured from something flat, and neither side is. Set it to"
NO_DIRECTION = "A point has no direction. Pick a face, an edge or an axis instead."
NO_MIDDLE = (
    "Nothing here is halfway between two things. Give two flat ones for one side, or"
    " use align."
)
NOT_ROUND = "One side has to be a round face, or there is nothing that could touch."
SMALL = 1e-9


@dataclass(frozen=True)
class Tied:
    on: tuple[Plane, Plane]
    """Where it sits on its first and its second part, as those were drawn."""
    tie: Tie


@dataclass(frozen=True)
class Side:
    """One side of a relationship, on its part as that was drawn."""

    thing: Thing
    radius: float = 0
    """Of a round face. Below 0 for a hole, which has its material around it."""

    @property
    def seat(self) -> Plane:
        """Its z is the way it faces, or the way the line goes."""
        thing = self.thing
        if isinstance(thing, Plane):
            return thing
        if isinstance(thing, Vector):
            return Plane(thing)
        return Plane(thing.position, across(thing.direction), thing.direction)


def aligned(sides: tuple[Side, Side], reverse: bool, offset: float) -> Tied:
    """Two things on one another. This does the centers as well, as those are the same
    with something in the middle."""
    kinds = [type(side.thing) for side in sides]
    swaps = kinds.index(Plane) == 1 if Plane in kinds else kinds == [Vector, Axis]
    held: dict[frozenset[type], TieKind] = {
        frozenset({Plane}): "flush",
        frozenset({Axis}): "in-line",
        frozenset({Vector}): "point",
        frozenset({Vector, Axis}): "point-on-line",
        frozenset({Vector, Plane}): "point-on-flat",
        frozenset({Axis, Plane}): "line-on-flat",
    }
    kind = held[frozenset(kinds)]
    if offset and Plane not in kinds:
        raise NoPlace(f"{NEEDS_FLAT} 0.")
    lean = math.pi / 2 if kind == "line-on-flat" else None
    return _tied(sides, Tie(kind, swaps, lean), reverse, offset)


def angled(sides: tuple[Side, Side], reverse: bool, angle: float) -> Tied:
    things = [side.thing for side in sides]
    if any(isinstance(thing, Vector) for thing in things):
        raise NoPlace(NO_DIRECTION)
    if is_mixed := isinstance(things[0], Plane) != isinstance(things[1], Plane):
        if not -90 <= angle <= 90:
            raise NoPlace(
                "Between something flat and a line, an angle goes from -90 to 90."
            )
        angle = 90 - angle
    elif not 0 <= angle <= 180:
        raise NoPlace("An angle goes from 0 to 180. Use reverse for the other side.")
    swaps = is_mixed and isinstance(things[1], Plane)
    faces = all(isinstance(thing, Plane) for thing in things)
    if min(angle, 180 - angle) < 1e-7:
        # They run the same way, which takes away one more way to turn.
        turns_over = reverse != (angle > 90)
        return _tied(sides, Tie("parallel", swaps, faces=faces), turns_over)
    tie = Tie("leaning", swaps, math.radians(angle), faces=faces)
    return _tied(sides, tie, reverse)


def touching(sides: tuple[Side, Side], reverse: bool, gap: float) -> Tied:
    first, second = sides
    round_ones = [side for side in sides if side.radius]
    if not round_ones:
        raise NoPlace(NOT_ROUND)
    if len(round_ones) == 1:
        other = second if first.radius else first
        if not isinstance(other.thing, Plane):
            raise NoPlace("A round face can only touch a flat one or a round one.")
        far = abs(round_ones[0].radius) + gap
        tie = Tie("line-on-flat", first.radius != 0, math.pi / 2)
        return _tied(sides, tie, False, -far if reverse else far)
    a, b = first.radius, second.radius
    is_inside = (a * b < 0) != reverse
    if is_inside:
        # The pin goes in the hole, and otherwise the thinner one in the other.
        away = abs(abs(a) - abs(b))
        if a * b < 0 and max(a, b) > -min(a, b) + SMALL:
            raise NoPlace(
                "The round part is wider than the hole, so it can't touch it."
            )
        if gap > away + SMALL:
            raise NoPlace(
                f"There is only room for a gap of {away:.4g} mm between these two."
            )
        away = max(away - gap, 0)
    else:
        away = abs(a) + abs(b) + gap
    if away < 0:
        raise NoPlace("With this gap, one would be past the middle of the other.")
    if away < SMALL:  # As wide as each other, so it fits like a pin.
        turns_over = first.seat.z_dir.dot(second.seat.z_dir) < 0
        return _tied(sides, Tie("in-line"), turns_over)
    return _tied(sides, Tie("touching", away=away), False)


def _tied(sides: tuple[Side, Side], tie: Tie, reverse: bool, offset: float = 0) -> Tied:
    """`offset` is how far along its z the first place goes, or the second one if that
    is what it is measured from. `reverse` turns the other one over."""
    seats = [side.seat for side in sides]
    base, other = (1, 0) if tie.swaps else (0, 1)
    if offset:
        plane = seats[base]
        at = plane.origin + plane.z_dir * offset
        seats[base] = Plane(at, plane.x_dir, plane.z_dir)
    if reverse:
        plane = seats[other]
        seats[other] = Plane(plane.origin, plane.x_dir, plane.z_dir * -1)
    return Tied((seats[0], seats[1]), tie)
