"""Reads names that say where an edge starts and ends, and which way it goes.

What they mean is in `runs.py`. This only needs the text, and doesn't use the CAD
libraries, as the server looks at every file that it saves.
"""

import re
from dataclasses import dataclass
from math import hypot

from everydaycad.placing import Triple

WITHIN = 0.5
"""The cosine of 60 degrees. A way that a name is given for is at most 45 degrees from
what the name says. In a plane it is at most 30, so what fits is never more than 90 from
what it was."""
IS_ALONG = 0.5 - 1e-6
"""How much of a way of length 1 has to be along an axis for the name to have it."""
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
        said = [0.0, 0.0, 0.0]
        for each in self.along.split(" and "):
            said["xyz".index(each[-1])] = -1 if each[0] == "-" else 1
        dot = sum(a * b for a, b in zip(said, way, strict=True))
        return dot > WITHIN * hypot(*said)


def read(name: str) -> Told | None:
    """What it says about that, or None if it doesn't."""
    found = TOLD.fullmatch(name)
    return Told(*found.groups()) if found else None


def along(way: Triple) -> str:
    """The axes that something goes along, the way that names say it."""
    return " and ".join(
        f"{'-' if size < 0 else ''}{axis}"
        for axis, size in zip("xyz", way, strict=True)
        if abs(size) >= IS_ALONG
    )
