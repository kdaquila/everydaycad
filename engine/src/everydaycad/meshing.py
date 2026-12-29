"""How finely curves are cut into triangles, for every file that is made of those."""

import math
from collections.abc import Mapping
from typing import Literal

from build123d import Shape
from nanocct.BRepMesh import BRepMesh_IncrementalMesh
from nanocct.BRepTools import BRepTools

type Fineness = Literal["coarse", "normal", "fine"]

# How far the triangles may stray from the real surface in mm, and how much they may
# turn from one to the next in degrees. The second keeps small holes round.
FINENESS: Mapping[Fineness, tuple[float, float]] = {
    "coarse": (0.5, 30),
    "normal": (0.1, 15),
    "fine": (0.01, 5),
}


def cut_into_triangles(shape: Shape, fineness: Fineness | float) -> None:
    """Open CASCADE keeps the triangles on the faces, where they can be read.
    A number is how far they may stray, in mm."""
    if isinstance(fineness, str):
        within, turn = FINENESS[fineness]
    else:
        within, turn = fineness, FINENESS["normal"][1]
    # Drop any that are there already, as they can be finer or coarser.
    BRepTools.Clean_s(shape.wrapped)
    BRepMesh_IncrementalMesh(shape.wrapped, within, False, math.radians(turn), True)
