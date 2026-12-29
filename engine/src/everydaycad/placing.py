"""Where a part is, once it has been moved from where its steps drew it.

The steps never see this: they build every part where it was drawn, and `Placing` puts
the finished part, or a point on it, in its place. The page has the same rules in
`web/src/move/placing.ts`. This is all plain numbers, and doesn't use the CAD libraries.

A turn is kept as a quaternion: half the angle's cosine, and the axis times its sine.
Turns can be added up without ever drifting, and there is no way a part can be turned
where the numbers jump or get less exact, as three angles would.
"""

import math
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass

from everydaycad.format_types import Combine, EcadDocument, PartPlace, Turn

type Triple = tuple[float, float, float]

AXES: dict[str, Triple] = {"X": (1, 0, 0), "Y": (0, 1, 0), "Z": (0, 0, 1)}
ORIGIN: Triple = (0, 0, 0)


@dataclass(frozen=True)
class Placing:
    """First turned around 0, 0, 0, then moved.

    A mirror image is one too, though no part is ever placed like that: only what steps
    make can be flipped, and `written` knows nothing of it."""

    turn: tuple[float, float, float, float] = (1, 0, 0, 0)
    """The cosine, and then x, y and z. Together they have a length of 1."""
    moved: Triple = ORIGIN
    flipped: bool = False
    """Whether all of it goes to the other side of 0, 0, 0 before the turn. That and the
    right turn make any mirror image."""

    @staticmethod
    def of(place: PartPlace | None) -> "Placing":
        """What the file says. A turn around nothing is a problem that the file's check
        reports, and turns nothing here."""
        if place is None:
            return DRAWN
        turned, moved = place.turned, place.moved or ORIGIN
        turn = turning(turned.angle, turned.around) if turned else DRAWN
        return Placing(turn.turn, (moved[0], moved[1], moved[2]))

    @property
    def is_drawn(self) -> bool:
        """Whether it leaves everything where it was drawn."""
        return self.written() is None

    @property
    def matrix(self) -> tuple[Triple, Triple, Triple]:
        """The turn, as rows. What is only rounding error is gone, so that a quarter
        turn keeps flat things exactly flat."""
        w, x, y, z = self.turn
        rows = (
            (1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)),
            (2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)),
            (2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)),
        )
        way = -1 if self.flipped else 1
        a, b, c = (_rounded((way * it for it in row), 15) for row in rows)
        return a, b, c

    def way(self, way: Sequence[float]) -> Triple:
        """A direction, turned along."""
        x, y, z = (
            sum(r * v for r, v in zip(row, way, strict=True)) for row in self.matrix
        )
        return x, y, z

    def point(self, at: Sequence[float]) -> Triple:
        """Where a point of the part as it was drawn is now."""
        (x, y, z), (a, b, c) = self.way(at), self.moved
        return x + a, y + b, z + c

    def then(self, other: "Placing") -> "Placing":
        """This one first, and then the other, both seen in the document."""
        a, b, c, d = other.turn
        w, x, y, z = self.turn
        turn = (
            a * w - b * x - c * y - d * z,
            a * x + b * w + c * z - d * y,
            a * y - b * z + c * w + d * x,
            a * z + b * y - c * x + d * w,
        )
        long = math.hypot(*turn)
        w, x, y, z = (each / long for each in turn)
        flipped = self.flipped != other.flipped
        return Placing((w, x, y, z), other.point(self.moved), flipped)

    @property
    def undone(self) -> "Placing":
        """What puts things back where they were drawn."""
        w, x, y, z = self.turn
        back = Placing((w, -x, -y, -z), flipped=self.flipped)
        a, b, c = back.way(self.moved)
        return Placing(back.turn, (-a, -b, -c), self.flipped)

    @property
    def turned(self) -> tuple[float, Triple] | None:
        """The turn as an angle in degrees, over -180 to 180, and the way it goes
        around. The largest number of that way is above 0, so that the same turn is
        always written the same."""
        w, *axis = self.turn
        long = math.hypot(*axis)
        angle = math.degrees(2 * math.atan2(long, w))
        angle = round(angle - 360 if angle > 180 else angle, 11)
        if not angle or not long:
            return None
        most = max(map(abs, axis))
        if next(each for each in axis if abs(each) > most - 1e-9) < 0:
            angle, long = -angle, -long
        x, y, z = _rounded((each / long for each in axis), 14)
        return 180 if angle == -180 else angle, (x, y, z)

    def written(self) -> PartPlace | None:
        """As the file has it, without the last digits, where rounding errors add up. A
        part of a meter stays exact to a billionth of a mm. None if it is as drawn."""
        moved, turned = _rounded(self.moved, 10), self.turned
        if turned is None and max(map(abs, moved)) < 1e-9:
            return None
        return PartPlace(
            moved=moved if any(moved) else None,
            turned=Turn(angle=turned[0], around=turned[1]) if turned else None,
        )


DRAWN = Placing()


def in_wholes(
    document: EcadDocument, placings: Mapping[str, Placing]
) -> dict[str, Placing]:
    """Where the parts are that combines have used up: on the part that each is in now.
    `placings` is where the parts are."""
    found: dict[str, Placing] = {}
    for step in reversed(document.steps):  # A whole can be used up itself later.
        if not isinstance(step, Combine) or step.keep:
            continue
        whole = found.get(step.part) or placings.get(step.part, DRAWN)
        for other in step.others:
            found[other.part] = Placing.of(other.place).then(whole)
    return found


def turning(
    degrees: float, around: Sequence[float], about: Sequence[float] = ORIGIN
) -> Placing:
    """A turn around a line through the point `about`."""
    most = max(map(abs, around))
    if not most:
        return DRAWN
    ways = [each / most for each in around]  # as squaring a huge number is too much
    long = math.hypot(*ways)
    half = math.radians(degrees % 720) / 2
    x, y, z = (each / long * math.sin(half) for each in ways)
    turn = Placing((math.cos(half), x, y, z))
    a, b, c = (at - now for at, now in zip(about, turn.point(about), strict=True))
    return Placing(turn.turn, (a, b, c))


def moving(by: Sequence[float]) -> Placing:
    return Placing(moved=(by[0], by[1], by[2]))


def mirroring(at: Sequence[float], out: Sequence[float]) -> Placing:
    """To the other side of the plane through `at` that faces along `out`."""
    # Half a turn around that way, and all of it through one point, is a mirror image.
    half = turning(180, out)
    flip = Placing(half.turn, flipped=True)
    a, b, c = (it - now for it, now in zip(at, flip.point(at), strict=True))
    return Placing(half.turn, (a, b, c), flipped=True)


def _rounded(numbers: Iterable[float], places: int) -> Triple:
    x, y, z = (round(each, places) + 0.0 for each in numbers)
    return x, y, z
