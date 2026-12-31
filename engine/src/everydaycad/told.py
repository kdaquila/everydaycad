"""Reads names that say where an edge starts and ends, and which way it goes, and those
that say a side of a round face or a quarter of a tilted circle.

What they mean is in `runs.py`, `sides.py` and `quarters.py`. This only needs the text,
and doesn't use the CAD libraries, as the server looks at every file that it saves.
"""

import re
from collections.abc import Sequence
from dataclasses import dataclass
from itertools import permutations
from math import hypot, sqrt

from everydaycad.placing import Triple

WITHIN = 0.5
"""The cosine of 60 degrees. A way that a name is given for is at most 28 degrees from
what the name says, so what fits is never more than 90 from what it was."""
ONE_FACE = r"[^,\[\]]+"
TOLD = re.compile(
    rf"(.+?)\[from ({ONE_FACE}), to ({ONE_FACE}), "
    r"along (-?[xyz](?: and -?[xyz])*)\]"
)


@dataclass(frozen=True)
class Told:
    """What a name says about where an edge starts and ends."""

    base: str
    """The name without that."""
    start: str
    end: str
    along: str
    """Such as `x and -y`."""

    def __str__(self) -> str:
        return f"{self.base}[from {self.start}, to {self.end}, along {self.along}]"

    def is_way(self, way: Triple) -> bool:
        """Whether this is about the way that it says."""
        return _is_way(self.along, way)


@dataclass(frozen=True)
class OnSide:
    """What a name says about a side line."""

    face: str
    toward: str
    """From the axis to the line, by the axes of the document, such as `x and -y`."""

    def __str__(self) -> str:
        return f"{self.face}[side {self.toward}]"

    def is_way(self, way: Triple) -> bool:
        return _is_way(self.toward, way)


@dataclass(frozen=True)
class OnQuarter:
    """What a name says about a quarter of a tilted circle or ellipse."""

    edge: str
    toward: str
    """From the middle to it, by the axes of the document, such as `x and -y`."""

    @property
    def faces(self) -> frozenset[str]:
        """The same for an edge whichever of its two faces is named first."""
        return frozenset(self.edge.split(" & "))

    def __str__(self) -> str:
        return f"{self.edge}[quarter {self.toward}]"


WAY = r"(-?[xyz](?: and -?[xyz])*)"
SIDE = re.compile(rf"(.+)\[side {WAY}\]")
QUARTER = re.compile(rf"(.+)\[quarter {WAY}\]")


def read_side(name: str) -> OnSide | None:
    """The same for a side line, or None if it isn't one."""
    found = SIDE.fullmatch(name)
    return OnSide(*found.groups()) if found and _is_one_way(found[2]) else None


def read_quarter(name: str) -> OnQuarter | None:
    """The same for a quarter of a tilted circle or ellipse."""
    found = QUARTER.fullmatch(name)
    return OnQuarter(*found.groups()) if found and _is_one_way(found[2]) else None


def _is_one_way(words: str) -> bool:
    """Each axis goes in once: nothing is on the sides x and -x."""
    axes = words.replace("-", "").split(" and ")
    return len({*axes}) == len(axes)


NEARER = 0.25
"""How much better than any other way round the names have to fit, for each name that
would then be somewhere else. In words for one of them, that one fits 0.42 better."""


def which_ways(words: Sequence[str], ways: Sequence[Triple]) -> list[int | None]:
    """Which of these each of the words mean, or None where that isn't clear. The words
    are for one thing, and so they decide together: one can be about halfway between two
    ways while the others leave no doubt. No two get the same."""
    said = [said_way(each) for each in words]
    fit = [
        [sum(a * b for a, b in zip(it, way, strict=True)) for way in ways]
        for it in said
    ]
    found: list[int | None] = [None] * len(words)
    # The one that fits best comes first, or else the one that was there first.
    for at in sorted(range(len(words)), key=lambda at: -round(max(fit[at]), 9)):
        most = max(fit[at])
        # Right between two, it is the one that no other has.
        near = [way for way, size in enumerate(fit[at]) if most - size < 1e-9]
        free = [way for way in near if way not in found]
        if most > WITHIN and free:
            found[at] = free[0]
    those = [(fit[at], way) for at, way in enumerate(found) if way is not None]
    for other in permutations(range(len(ways)), len(those)):
        better = [
            sizes[way] - sizes[instead]
            for (sizes, way), instead in zip(those, other, strict=True)
            if way != instead
        ]
        if better and sum(better) <= NEARER * len(better):
            return [None] * len(words)
    return found


def is_same_side(a: str, b: str) -> bool:
    """Whether two names say the same side line. The words change where the direction is
    halfway between two."""
    one, other = read_side(a), read_side(b)
    if not one or not other or one.face != other.face:
        return False
    ways = said_way(one.toward), said_way(other.toward)
    return sum(x * y for x, y in zip(*ways, strict=True)) > 0


def _is_way(words: str, way: Triple) -> bool:
    return sum(a * b for a, b in zip(said_way(words), way, strict=True)) > WITHIN


def said_way(words: str) -> Triple:
    """The way that words such as `x and -y` say, 1 long."""
    said = [0.0, 0.0, 0.0]
    for each in words.split(" and "):
        said["xyz".index(each[-1])] = -1 if each[0] == "-" else 1
    x, y, z = said
    size = hypot(x, y, z)
    return x / size, y / size, z / size


def read(name: str) -> Told | None:
    """What it says about that, or None if it doesn't."""
    found = TOLD.fullmatch(name)
    return Told(*found.groups()) if found else None


def along(way: Triple) -> str:
    """The axes that something goes along, the way that names say it. That is one axis,
    or halfway between two or three: whichever is closest."""
    sizes = sorted(map(abs, way), reverse=True)
    # A bit more than rounding error, so that those halfway don't go back and forth.
    count = max((1, 2, 3), key=lambda n: sum(sizes[:n]) / sqrt(n) - n * 1e-6)
    order = sorted(range(3), key=lambda at: -abs(way[at]))
    return " and ".join(
        f"{'-' if way[at] < 0 else ''}{'xyz'[at]}" for at in sorted(order[:count])
    )
