"""Reads names that say where an edge starts and ends, and which way it goes, and those
that say a side of a round face.

What they mean is in `runs.py` and `sides.py`. This only needs the text, and doesn't
use the CAD libraries, as the server looks at every file that it saves.
"""

import re
from dataclasses import dataclass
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


SIDE = re.compile(r"(.+)\[side (-?[xyz](?: and -?[xyz])*)\]")


def read_side(name: str) -> OnSide | None:
    """The same for a side line, or None if it isn't one."""
    found = SIDE.fullmatch(name)
    if not found:
        return None
    axes = found[2].replace("-", "").split(" and ")
    # Each goes in once: nothing is on the sides x and -x.
    return OnSide(*found.groups()) if len({*axes}) == len(axes) else None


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
