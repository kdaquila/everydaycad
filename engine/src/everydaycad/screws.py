"""The holes that metric screws need.

`screws.json` has the numbers, in mm. The page reads the same file. They come from:

- `close`, `normal` and `loose`: ISO 273, which calls them fine, medium and coarse.
- `counterbore`, its diameter and depth: DIN 974-1, row 1, for socket head cap screws
  (ISO 4762) without a washer. The depth is the height of the head and a little more:
  0.4 up to M6, and 0.6 from M8. M2 and M2.5 aren't there, as published tables disagree
  about them.
- `countersink`, its diameter, at 90 degrees: DIN 74 form F, for hexagon socket
  countersunk screws (ISO 10642). Those have the biggest heads, so slotted and
  cross-recessed ones (ISO 2009, ISO 7046) fit too, and sit a little deeper. DIN 74 has
  no M2 and M2.5, so those two are from ISO 15065, for slotted and cross-recessed ones.
"""

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from everydaycad.closest import closest
from everydaycad.format import NotFound
from everydaycad.guard import guard_all


@dataclass(frozen=True)
class Screw:
    """The sizes of holes for a metric screw, as plain numbers for `Part.hole`."""

    name: str
    close: float
    """The diameter of a hole that it just fits through."""
    normal: float
    loose: float
    counterbore: tuple[float, float] | None = None
    """The diameter and depth, for a socket head cap screw. None for M2 and M2.5."""
    countersink: float | None = None
    """The diameter, for a head of 90 degrees."""


def _read() -> dict[str, Screw]:
    path = Path(__file__).with_name("screws.json")
    table: dict[str, dict[str, Any]] = json.loads(path.read_text("utf-8"))
    found: dict[str, Screw] = {}
    for name, row in table.items():
        sizes: dict[str, Any] = dict(row)
        if bore := row.get("counterbore"):
            sizes["counterbore"] = (bore[0], bore[1])
        found[name] = Screw(name, **sizes)
    return found


SCREWS = _read()


def screw(name: str) -> Screw:
    """The holes for a screw, such as "M6". There are sizes from M2 to M12."""
    if name not in SCREWS:
        near = closest(name, SCREWS)
        meant = f' Did you mean "{near}"?' if near else ""
        there = ", ".join(SCREWS)
        raise NotFound(f"There are no sizes for {name}.{meant} There are for {there}.")
    return SCREWS[name]


guard_all(__name__)
